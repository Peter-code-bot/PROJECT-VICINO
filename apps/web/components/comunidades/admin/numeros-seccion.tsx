"use client";

import { useEffect, useState } from "react";
import { CalendarDays, Loader2 } from "lucide-react";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import type { NumerosDeComunidad } from "@/lib/comunidades/tipos";

const cargarNumeros = enSegundoPlano("cargarNumeros");

interface NumerosSeccionProps {
  communityId: string;
  /** Cambia cuando algo de Administrar pudo cambiar los conteos: se vuelven a leer. */
  version?: number;
}

/** Un item de `ultimos_eventos` (jsonb), con las claves que arma la RPC. */
interface UltimoEvento {
  event_id: string;
  titulo: string;
  inicia_at: string;
  asistentes_count: number;
}

/** `motivo` = por que no se pudieron volver a leer; los numeros son los de antes. */
type Estado =
  | { fase: "cargando" }
  | { fase: "listo"; numeros: NumerosDeComunidad; motivo?: string }
  | { fase: "error"; mensaje: string };

/** El jsonb viene como Json: se comprueba cada item y se descarta el que no encaje. */
function leerUltimosEventos(json: unknown): UltimoEvento[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((x): UltimoEvento[] => {
    if (typeof x !== "object" || x === null) return [];
    const o = x as Record<string, unknown>;
    if (typeof o.event_id !== "string" || typeof o.titulo !== "string" || typeof o.inicia_at !== "string") return [];
    const asistentes = typeof o.asistentes_count === "number" ? o.asistentes_count : 0;
    return [{ event_id: o.event_id, titulo: o.titulo, inicia_at: o.inicia_at, asistentes_count: asistentes }];
  });
}

/** DD/MM/YYYY en hora de Puebla (UTC-6 todo el ano). */
function fechaPuebla(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const p = new Date(t.getTime() - 6 * 3_600_000);
  const d = String(p.getUTCDate()).padStart(2, "0");
  const m = String(p.getUTCMonth() + 1).padStart(2, "0");
  return `${d}/${m}/${p.getUTCFullYear()}`;
}

function Cifra({ etiqueta, valor }: { etiqueta: string; valor: number }) {
  return (
    <div className="rounded-2xl bg-[color:var(--card)] p-3.5 shadow-[inset_0_0_0_1px_var(--border)]">
      <p className="font-heading text-2xl font-bold tabular-nums text-[color:var(--fg)]">{valor}</p>
      <p className="text-xs text-[color:var(--fg-muted)]">{etiqueta}</p>
    </div>
  );
}

/**
 * Administrar > Numeros: solo conteos (nunca nada por persona), tal como los
 * devuelve numeros_de_mi_comunidad.
 */
export function NumerosSeccion({ communityId, version = 0 }: NumerosSeccionProps) {
  const [estado, setEstado] = useState<Estado>({ fase: "cargando" });

  // Al volver a leer no se pinta «Cargando»: los de antes siguen a la vista, y
  // se quedan si la lectura falla.
  useEffect(() => {
    // Falso en cuanto se pide otra vez: solo vale la respuesta del ultimo pedido.
    let vivo = true;
    const fallar = (mensaje: string) =>
      setEstado((e) => (e.fase === "listo" ? { ...e, motivo: mensaje } : { fase: "error", mensaje }));
    void (async () => {
      try {
        const r = await cargarNumeros(communityId);
        if (!vivo) return;
        if ("error" in r) fallar(r.error);
        else setEstado({ fase: "listo", numeros: r.data });
      } catch (error) {
        const mensaje = avisoDeCorte(error, "No se pudieron leer los números. Revisa tu conexión.");
        if (vivo) fallar(mensaje);
      }
    })();
    return () => {
      vivo = false;
    };
  }, [communityId, version]);

  if (estado.fase === "cargando") {
    return (
      <div className="flex items-center gap-2 px-1 py-2 text-sm text-[color:var(--fg-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span role="status">Cargando números</span>
      </div>
    );
  }
  if (estado.fase === "error") {
    return (
      <div className="space-y-2">
        <p className="px-1 text-sm text-[color:var(--fg-muted)]">{estado.mensaje}</p>
        <BotonActualizar mensaje={estado.mensaje} />
      </div>
    );
  }

  const n = estado.numeros;
  const ultimos = leerUltimosEventos(n.ultimos_eventos);

  return (
    <div className="space-y-4">
      {estado.motivo && (
        <div className="space-y-2">
          <p role="status" className="px-1 text-sm text-[color:var(--fg-muted)]">
            {estado.motivo} Estos son los de antes.
          </p>
          <BotonActualizar mensaje={estado.motivo} />
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <Cifra etiqueta="Miembros activos" valor={n.miembros_activos ?? 0} />
        <Cifra etiqueta="Eventos próximos" valor={n.eventos_proximos ?? 0} />
        <Cifra etiqueta="Altas en 7 días" valor={n.altas_7d ?? 0} />
        <Cifra etiqueta="Altas en 30 días" valor={n.altas_30d ?? 0} />
        <Cifra etiqueta="Altas por enlace" valor={n.altas_por_enlace ?? 0} />
      </div>

      <div className="space-y-2">
        <h3 className="px-1 font-heading text-[13px] font-bold text-[color:var(--fg)]">
          Asistentes de los últimos eventos
        </h3>
        {ultimos.length === 0 ? (
          <p className="px-1 text-sm text-[color:var(--fg-muted)]">Todavía no hay eventos que ya hayan pasado.</p>
        ) : (
          <ul className="divide-y divide-[color:var(--border)]/15 overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
            {ultimos.map((e) => (
              <li key={e.event_id} className="flex items-center gap-3 p-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-brand-texto">
                  <CalendarDays className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[color:var(--fg)]">{e.titulo}</p>
                  <p className="text-[11px] text-[color:var(--fg-dim)]">{fechaPuebla(e.inicia_at)}</p>
                </div>
                <p className="shrink-0 text-sm font-semibold tabular-nums text-[color:var(--fg)]">
                  {e.asistentes_count} {e.asistentes_count === 1 ? "asistente" : "asistentes"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
