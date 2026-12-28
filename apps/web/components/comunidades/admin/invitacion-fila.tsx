"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import { Copy, Download, ExternalLink, Loader2, MessageCircle, QrCode, Ban } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  enlaceInvitacion,
  enlaceWhatsApp,
  estadoDeInvitacion,
  textoInvitacion,
  type EstadoInvitacion,
} from "@/lib/comunidades/invitaciones";
import { traerALaVista } from "@/lib/traer-a-la-vista";
import { formatoFechaPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { EnlaceExterno } from "../enlace-externo";

/** Una fila de invitaciones_de_comunidad con los dos campos que la base puede dar NULL. */
export interface InvitacionFila {
  invite_id: string;
  token: string;
  expira_at: string;
  max_usos: number | null;
  usos: number;
  entra_directo: boolean;
  revocada_at: string | null;
}

const ETIQUETA_ESTADO: Record<EstadoInvitacion, string> = {
  vigente: "Activo",
  caducada: "Caducado",
  revocada: "Revocado",
  agotada: "Agotado",
};

const CLASE_BOTON =
  "inline-flex h-9 items-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-3.5 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-50";

interface InvitacionFilaProps {
  invitacion: InvitacionFila;
  nombreComunidad: string;
  esPrivada: boolean;
  ahora: Date;
  onRevocar: (invitacion: InvitacionFila) => void;
}

function textoUsos(usos: number, maxUsos: number | null): string {
  if (maxUsos === null) return usos === 1 ? "1 uso" : `${usos} usos`;
  return `${usos} de ${maxUsos} usos`;
}

async function copiar(texto: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(texto);
    toast.success("Enlace copiado");
  } catch {
    // WebView o permiso del portapapeles: se dice, no se calla.
    toast.error("No se pudo copiar el enlace. Compártelo con WhatsApp o con el QR.");
  }
}

/** El QR del enlace; `qrcode` se baja solo cuando alguien abre el panel. */
function PanelQr({ enlace }: { enlace: string }) {
  const [imagen, setImagen] = useState<string | null>(null);
  const [fallo, setFallo] = useState(false);
  const nativa = Capacitor.isNativePlatform();

  useEffect(() => {
    let cancelado = false;
    import("qrcode")
      .then(({ default: QRCode }) =>
        QRCode.toDataURL(enlace, { margin: 2, width: 720, errorCorrectionLevel: "M" }),
      )
      .then((url) => {
        if (!cancelado) setImagen(url);
      })
      .catch(() => {
        if (cancelado) return;
        setFallo(true);
        toast.error("No se pudo generar el código QR.");
      });
    return () => {
      cancelado = true;
    };
  }, [enlace]);

  if (fallo) {
    return <p className="text-xs text-[color:var(--fg-muted)]">No se pudo generar el código QR.</p>;
  }
  if (!imagen) {
    return (
      <div className="flex h-48 items-center justify-center" role="status" aria-label="Generando código QR">
        <Loader2 className="h-5 w-5 animate-spin text-[color:var(--fg-muted)]" />
      </div>
    );
  }
  // Como en codigo-entrega.tsx: este bloque no se graba.
  return (
    <div
      data-sentry-block
      ref={traerALaVista}
      // Se abre debajo de los botones: el margen es lo que ocupa la barra de abajo.
      className="flex scroll-mb-[calc(env(safe-area-inset-bottom)+7rem)] flex-col items-center gap-3"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- data URL generada aqui */}
      <img src={imagen} alt="Código QR de la invitación" className="h-56 w-56 rounded-xl bg-white" />
      {nativa ? (
        <EnlaceExterno href={`${enlace}/qr`} data-interaccion-control="qr_invitacion" className={CLASE_BOTON}>
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          Abrir imagen
        </EnlaceExterno>
      ) : (
        <a href={imagen} download="invitacion-vicino.png" data-interaccion-control="qr_invitacion" className={CLASE_BOTON}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Descargar QR
        </a>
      )}
    </div>
  );
}

export function InvitacionFilaItem({ invitacion, nombreComunidad, esPrivada, ahora, onRevocar }: InvitacionFilaProps) {
  const [qrAbierto, setQrAbierto] = useState(false);
  const estado = estadoDeInvitacion(invitacion, ahora);
  const vigente = estado === "vigente";
  const enlace = enlaceInvitacion(invitacion.token);

  return (
    <li className="space-y-3 rounded-2xl bg-[color:var(--card)] p-3.5 shadow-[inset_0_0_0_1px_var(--border)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold text-[color:var(--fg)]">{textoUsos(invitacion.usos, invitacion.max_usos)}</p>
          <p className="text-xs text-[color:var(--fg-muted)]">Caduca {formatoFechaPuebla(invitacion.expira_at)}</p>
          {/* En una publica la base guarda false siempre: no hay nada que ensenar. */}
          {esPrivada && (
            <p className="text-xs text-[color:var(--fg-muted)]">
              {invitacion.entra_directo ? "Entran directo" : "Piden permiso para entrar"}
            </p>
          )}
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold",
            vigente
              ? "bg-[color:var(--brand-tint)] text-brand-texto"
              : "bg-[color:var(--card-2)] text-[color:var(--fg-muted)]",
          )}
        >
          {ETIQUETA_ESTADO[estado]}
        </span>
      </div>

      {vigente && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void copiar(enlace)} data-interaccion-control="copiar_invitacion" className={CLASE_BOTON}>
            <Copy className="h-4 w-4" aria-hidden="true" />
            Copiar
          </button>
          <EnlaceExterno href={enlaceWhatsApp(textoInvitacion(nombreComunidad, enlace))} data-interaccion-control="whatsapp_invitacion" className={CLASE_BOTON}>
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
            WhatsApp
            <span className="sr-only"> (se abre fuera de VICINO)</span>
          </EnlaceExterno>
          <button
            type="button"
            aria-expanded={qrAbierto}
            onClick={() => setQrAbierto((v) => !v)}
            data-interaccion-control="qr_invitacion"
            className={CLASE_BOTON}
          >
            <QrCode className="h-4 w-4" aria-hidden="true" />
            QR
          </button>
          <button
            type="button"
            onClick={() => onRevocar(invitacion)}
            data-interaccion-control="revocar_invitacion"
            className={cn(CLASE_BOTON, "text-[color:var(--danger,#dc2626)]")}
          >
            <Ban className="h-4 w-4" aria-hidden="true" />
            Revocar
          </button>
        </div>
      )}

      {vigente && qrAbierto && <PanelQr enlace={enlace} />}
    </li>
  );
}
