"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { markAsRead, markAllAsRead } from "./actions";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { useNotificationUnread } from "@/components/layout/notification-unread-provider";
import { formatRelativeTime } from "@vicino/shared";
import {
  MessageCircle,
  Handshake,
  Star,
  Award,
  AlertTriangle,
  Bell,
  ChevronRight,
  CalendarCheck,
  CalendarX,
  Calendar,
  BellRing,
  MessageSquareText,
  UserPlus,
  Users,
  Shield,
  CalendarDays,
  CreditCard,
  ShieldAlert,
  Flag,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getNotificationHref } from "@/lib/notificaciones/destino";
import { avisarError, pideActualizar } from "@/lib/avisar-error";
import { sinLanzar } from "@/lib/sin-lanzar";

interface TipoConfig {
  icon: typeof Bell;
  iconBg: string;
  iconColor: string;
  tag: string | null;
  tagBg?: string;
  tagColor?: string;
  accent: boolean;
}

const TIPO_CONFIG: Record<string, TipoConfig> = {
  cita_agendada: {
    icon: CalendarCheck,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Cita",
    tagBg: "bg-[color:var(--bg)]",
    tagColor: "text-[color:var(--fg)]",
    accent: true,
  },
  cita_cancelada: {
    icon: CalendarX,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Cancelada",
    tagBg: "bg-[color:var(--bg)]",
    tagColor: "text-[color:var(--fg)]",
    accent: true,
  },
  recordatorio_cita_1d: {
    icon: Calendar,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Recordatorio",
    tagBg: "bg-[color:var(--bg)]",
    tagColor: "text-[color:var(--fg)]",
    accent: true,
  },
  recordatorio_cita_1h: {
    icon: BellRing,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "En 1 hora",
    tagBg: "bg-[color:var(--bg)]",
    tagColor: "text-[color:var(--fg)]",
    accent: true,
  },
  recordatorio_cliente: {
    icon: BellRing,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Recordatorio",
    tagBg: "bg-[color:var(--bg)]",
    tagColor: "text-[color:var(--fg)]",
    accent: true,
  },
  message: {
    icon: MessageCircle,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  sale_confirmation: {
    icon: Handshake,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  // La otra persona cancelo o rechazo la venta (lib/chat/avisar-venta-cerrada.ts).
  venta_cancelada: {
    icon: Handshake,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  sale_completed: {
    icon: Handshake,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  review_reminder: {
    icon: Star,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  trust_upgrade: {
    icon: Award,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  dispute: {
    icon: AlertTriangle,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  // Oferta recibida en una solicitud propia (20261222190000), o que se cerró una en la que ofertaste (20261231000100).
  solicitud_oferta: {
    icon: Handshake,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  // Un pago con tarjeta que cambió (20261231000300).
  aviso_de_pago: {
    icon: CreditCard,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  // Una alerta de los pagos, solo para administración (20261231000500). La etiqueta la separa de sus propias ventas.
  alerta_de_pago: {
    icon: ShieldAlert,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Administración",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
  // Entró algo a la cola crítica de moderación, solo para administración (20261231006800). No dice de qué se trata.
  moderacion_urgente: {
    icon: ShieldAlert,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Administración",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
  // Se cerró un reporte que mandaste (admin/moderation/actions.ts).
  reporte_revisado: {
    icon: Flag,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: null,
    accent: false,
  },
  // Comunidades (20260912200000 y 20260912230000). Basta el badge de la campana
  // (decision 11), y al telefono solo llegan los recordatorios de los eventos
  // (20261229000200). Cada una abre el hilo, la comunidad o el evento.
  comunidad_comentario: {
    icon: MessageSquareText,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Comunidad",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
  comunidad_solicitud: {
    icon: UserPlus,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Solicitud",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: true,
  },
  comunidad_solicitud_resuelta: {
    icon: Users,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Comunidad",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
  comunidad_moderador: {
    icon: Shield,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Comunidad",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
  comunidad_evento: {
    icon: CalendarDays,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Evento",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
  comunidad_evento_recordatorio: {
    icon: CalendarDays,
    iconBg: "bg-[color:var(--fg)]",
    iconColor: "text-[color:var(--bg)]",
    tag: "Evento",
    tagBg: "bg-[color:var(--brand-tint)]",
    tagColor: "text-brand-texto",
    accent: false,
  },
};

/**
 * Sin pedir que recargue aunque se pierda la respuesta: repetirlo no hace dano,
 * y tocar una notificacion puede haber abierto ya otra pantalla.
 */
const NO_SE_MARCO = "No se pudo marcar como leída. Intenta de nuevo.";
const mensajeDe = (e: unknown) => (e instanceof Error ? e.message : "No se pudo completar");

interface Notification {
  id: string;
  tipo: string;
  titulo: string;
  mensaje: string;
  // leida y created_at admiten NULL en la base (ambas con DEFAULT, pero el
  // tipo no puede afirmar lo que la columna no garantiza). leida NULL cuenta
  // como no leida en todo el archivo, que es como ya la trataban los `!n.leida`
  // de abajo; created_at NULL se traduce en no pintar la fecha relativa.
  leida: boolean | null;
  created_at: string | null;
  data: Record<string, unknown>;
}

interface NotificationListProps {
  notifications: Notification[];
  esVendedor: boolean;
}

export function NotificationList({ notifications, esVendedor }: NotificationListProps) {
  const router = useRouter();
  const { decrement, decrementAll, increment } = useNotificationUnread();
  const [localNotifs, setLocalNotifs] = useState<Notification[]>(notifications);

  // Resync when the RSC parent re-renders with a fresher snapshot (e.g. after
  // revalidatePath fires on return navigation). Server is the source of truth;
  // the local copy only exists to host the optimistic flip until that happens.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resincronizar con el servidor cuando el padre RSC trae una copia fresca
    setLocalNotifs(notifications);
  }, [notifications]);

  const markOneMutation = useOptimisticMutation(
    (notificationId: string) => sinLanzar(markAsRead(notificationId), NO_SE_MARCO),
    {
      onMutate: (notificationId) => {
        const previous = localNotifs;
        const target = previous.find((n) => n.id === notificationId);
        // Badge in layout.tsx counts only unread non-message rows; mirror that
        // filter here so the provider stays in sync with the server filter.
        const affectsBadge =
          target !== undefined && !target.leida && target.tipo !== "message";
        setLocalNotifs((curr) =>
          curr.map((n) => (n.id === notificationId ? { ...n, leida: true } : n)),
        );
        if (affectsBadge) decrement();
        return () => {
          setLocalNotifs(previous);
          if (affectsBadge) increment();
        };
      },
      onError: (e, notificationId) => {
        const tocada = localNotifs.find((n) => n.id === notificationId);
        const abrioOtra = tocada && getNotificationHref(tocada.tipo, tocada.data ?? {}, esVendedor);
        // Recargar la pantalla recien abierta borraria lo que se escriba en ella.
        avisarError(abrioOtra && pideActualizar(mensajeDe(e)) ? NO_SE_MARCO : mensajeDe(e));
      },
    },
  );

  const markAllMutation = useOptimisticMutation(
    () => sinLanzar(markAllAsRead(), "No se pudieron marcar como leídas. Intenta de nuevo."),
    {
      onMutate: () => {
        const previous = localNotifs;
        const unreadBadgeCount = previous.filter(
          (n) => !n.leida && n.tipo !== "message",
        ).length;
        setLocalNotifs((curr) =>
          curr.map((n) => (n.leida ? n : { ...n, leida: true })),
        );
        decrementAll();
        return () => {
          setLocalNotifs(previous);
          for (let i = 0; i < unreadBadgeCount; i += 1) increment();
        };
      },
      onError: (e) => avisarError(mensajeDe(e)),
    },
  );

  function handleClick(n: Notification) {
    const href = getNotificationHref(n.tipo, n.data ?? {}, esVendedor);
    if (!n.leida) {
      void markOneMutation.mutate(n.id);
    }
    if (href) router.push(href);
  }

  function handleMarkAllRead() {
    void markAllMutation.mutate(undefined);
  }

  const hasUnread = localNotifs.some((n) => !n.leida);
  const isPending = markOneMutation.isPending || markAllMutation.isPending;

  return (
    <div className="space-y-2">
      {hasUnread && (
        <button
          onClick={handleMarkAllRead}
          disabled={isPending}
          className="text-xs text-[color:var(--fg)] font-medium hover:underline mb-2 disabled:opacity-50"
        >
          Marcar todo como leído
        </button>
      )}

      {localNotifs.map((n) => {
        const config = TIPO_CONFIG[n.tipo] ?? TIPO_CONFIG.message!;
        const Icon = config.icon;
        const href = getNotificationHref(n.tipo, n.data ?? {}, esVendedor);

        return (
          <button
            key={n.id}
            onClick={() => handleClick(n)}
            className={cn(
              "w-full text-left flex items-start gap-3 rounded-xl p-4 transition-opacity cursor-pointer border-transparent",
              n.leida
                ? "bg-[color:var(--sidebar-bg)] opacity-70 hover:opacity-90"
                : "bg-[color:var(--sidebar-bg)] shadow-sm hover:opacity-90",
            )}
          >
            <div
              className={cn(
                "w-9 h-9 rounded-xl flex items-center justify-center shrink-0",
                config.iconBg,
                config.iconColor,
              )}
            >
              <Icon className="w-4 h-4" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap mb-0.5">
                <p className={cn("min-w-0 break-words text-sm", !n.leida && "font-semibold")}>{n.titulo}</p>
                {config.tag && (
                  <span
                    className={cn(
                      "inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold",
                      config.tagBg,
                      config.tagColor,
                    )}
                  >
                    {config.tag}
                  </span>
                )}
                {!n.leida && (
                  <span className="w-2 h-2 rounded-full bg-[color:var(--fg)] shrink-0" aria-label="No leída" />
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 break-words">{n.mensaje}</p>
              {n.created_at && (
                <p suppressHydrationWarning className="text-[10px] text-muted-foreground mt-1">
                  {formatRelativeTime(n.created_at)}
                </p>
              )}
            </div>
            {href && (
              <ChevronRight className="w-4 h-4 text-muted-foreground/40 shrink-0 mt-1" />
            )}
          </button>
        );
      })}
    </div>
  );
}
