import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { Star, ShoppingBag, User, MessageSquare, AlertOctagon, CalendarDays, EyeOff, HandHelping, House, Users } from "lucide-react";
import type { ReportTargetType } from "@vicino/shared";

export const metadata = { title: "Admin — Moderación" };

// Tipadas contra el enum compartido: un target_type nuevo sin su cola aqui es un
// error de type-check, no un reporte que nadie ve.
const COLAS: Record<ReportTargetType, { href: string; label: string; icon: React.ReactNode }> = {
  listing: {
    href: "/admin/moderation/listings",
    label: "Productos reportados",
    icon: <ShoppingBag className="w-5 h-5" />,
  },
  user: { href: "/admin/moderation/users", label: "Usuarios reportados", icon: <User className="w-5 h-5" /> },
  message: {
    href: "/admin/moderation/messages",
    label: "Mensajes reportados",
    icon: <MessageSquare className="w-5 h-5" />,
  },
  review: { href: "/admin/moderation/reviews", label: "Reseñas reportadas", icon: <Star className="w-5 h-5" /> },
  community_post: {
    href: "/admin/moderation/community-posts",
    label: "Publicaciones de comunidad reportadas",
    icon: <Users className="w-5 h-5" />,
  },
  community_event: {
    href: "/admin/moderation/community-events",
    label: "Eventos reportados",
    icon: <CalendarDays className="w-5 h-5" />,
  },
  community: {
    href: "/admin/moderation/communities",
    label: "Comunidades reportadas",
    icon: <House className="w-5 h-5" />,
  },
  purchase_request: {
    href: "/admin/moderation/requests",
    label: "Solicitudes reportadas",
    icon: <HandHelping className="w-5 h-5" />,
  },
};
const TIPOS = Object.keys(COLAS) as ReportTargetType[];

export default async function ModerationIndexPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  // Cada tipo lo cuenta la base: traer las filas y sumarlas aqui se queda corto a las
  // 1000, que es donde PostgREST corta sin avisar. Sin head: true, por lo de abajo.
  const conteos = await Promise.all(
    TIPOS.map((tipo) =>
      supabase
        .from("reports")
        .select("id", { count: "exact" })
        .eq("status", "pending")
        .eq("target_type", tipo)
        .limit(1),
    ),
  );
  const errorConteo = conteos.find(({ error }) => error)?.error;
  if (errorConteo) {
    Sentry.captureException(errorConteo, { tags: { action: "reports@moderation" } });
  }

  // Conteo de critical_reports pendientes de denuncia: exclusivo para admin (D-SEC-ADM-02).
  let criticalCount = 0;
  let falloCritico = false;
  if (isAdmin) {
    // Con head: true, un fallo llega sin cuerpo: un 404 pasa por bueno y los demas, sin motivo.
    const { count, error } = await supabase
      .from("critical_reports")
      .select("id", { count: "exact" })
      .is("authority_notified_at", null)
      .limit(1);
    // Sin el total tampoco se sabe si hay: un cero esconderia el aviso.
    falloCritico = error !== null || count === null;
    if (falloCritico) {
      Sentry.captureException(error ?? new Error("La respuesta llego sin el total"), { tags: { action: "critical_reports@moderation" } });
    }
    criticalCount = count ?? 0;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold">Moderación</h1>
        <p className="text-sm text-muted-foreground">
          Reportes pendientes de revisión. SLA: 48 horas hábiles.
        </p>
      </div>

      {/* Critical / CSAM banner (admin-only) */}
      {isAdmin && (falloCritico || criticalCount > 0) && (
        <Link
          href="/admin/moderation/critical"
          className="block rounded-2xl border border-red-500/40 bg-red-500/5 p-4 hover:bg-red-500/10 transition-colors"
        >
          <div className="flex items-center gap-3">
            <AlertOctagon className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
            <div className="flex-1">
              <p className="font-semibold text-sm text-red-700 dark:text-red-300">
                {falloCritico
                  ? "No se pudieron contar los reportes críticos"
                  : `${criticalCount} reporte${criticalCount === 1 ? "" : "s"} crítico${criticalCount === 1 ? "" : "s"} pendiente${criticalCount === 1 ? "" : "s"} de denuncia`}
              </p>
              <p className="text-xs text-red-600/80 dark:text-red-400/80">
                {falloCritico
                  ? "Puede haber alguno pendiente de denuncia: entra a revisarlos"
                  : "Acción legal requerida — revisar y registrar denuncia ante autoridad"}
              </p>
            </div>
          </div>
        </Link>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {TIPOS.map((tipo, i) => {
          const conteo = conteos[i];
          return (
            <ModerationCard
              key={tipo}
              {...COLAS[tipo]}
              // null: no se pudo contar. Un cero diria que no hay nada por revisar.
              count={!conteo || conteo.error ? null : conteo.count}
            />
          );
        })}
      </div>

      <Link
        href="/admin/moderation/hidden"
        className="inline-flex items-center gap-1 py-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <EyeOff className="w-4 h-4" /> Contenido oculto
      </Link>
    </div>
  );
}

function textoDeConteo(count: number | null): string {
  if (count === null) return "No se pudo contar";
  return count === 0 ? "Sin pendientes" : `${count} pendiente${count === 1 ? "" : "s"}`;
}

function ModerationCard({
  href,
  label,
  icon,
  count,
}: {
  href: string;
  label: string;
  icon: React.ReactNode;
  /** null si no se pudo contar */
  count: number | null;
}) {
  return (
    <Link
      href={href}
      className="flex items-center gap-3 rounded-xl border border-border/40 bg-background hover:bg-muted/40 p-4 transition-colors"
    >
      <div className="text-muted-foreground">{icon}</div>
      <div className="flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">
          {textoDeConteo(count)}
        </p>
      </div>
      {count !== null && count > 0 && (
        <span className="rounded-full bg-red-500/10 text-red-600 dark:text-red-400 px-2 py-0.5 text-xs font-semibold">
          {count}
        </span>
      )}
    </Link>
  );
}
