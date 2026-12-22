"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { presenciaSchema, type PresenciaPanel as EstadoPresencia } from "@/lib/admin/actividad-panel";
import { InfoMetrica } from "./info-metrica";

const formato = new Intl.NumberFormat("es-MX");
const actualizarCadaMs = 4_000;
const limiteConsultaMs = 8_000;

export function PresenciaPanel({ inicial }: { inicial: EstadoPresencia }) {
  const [dato, setDato] = useState<EstadoPresencia | null>(null);
  const activa = inicial.estado !== "desactivado";
  const valor = activa ? dato ?? inicial : inicial;

  useEffect(() => {
    if (!activa) return;
    const cliente = createClient();
    let timer: ReturnType<typeof setTimeout>;
    let consulta: AbortController | undefined;
    let cancelado = false;

    async function actualizar() {
      clearTimeout(timer);
      if (consulta || document.visibilityState !== "visible" || !navigator.onLine) return;
      const actual = new AbortController();
      consulta = actual;
      let limite: ReturnType<typeof setTimeout> | undefined;
      const vencimiento = new Promise<null>(resolver => {
        limite = setTimeout(() => { actual.abort(new DOMException("VICINO_METRICA_TIMEOUT", "TimeoutError")); resolver(null); }, limiteConsultaMs);
      });
      try {
        const respuesta = await Promise.race([cliente.rpc("obtener_presencia_panel").abortSignal(actual.signal), vencimiento]);
        if (cancelado) return;
        if (!respuesta) { setDato({ estado: "error" }); return; }
        if (actual.signal.aborted) return;
        const { data, error } = respuesta;
        const resultado = presenciaSchema.safeParse(data);
        setDato(error || !resultado.success ? { estado: "error" } : resultado.data);
      } catch {
        if (!cancelado && !actual.signal.aborted) setDato({ estado: "error" });
      } finally {
        clearTimeout(limite);
        consulta = undefined;
        if (!cancelado) timer = setTimeout(actualizar, actualizarCadaMs);
      }
    }

    const sinConexion = () => {
      consulta?.abort();
      setDato({ estado: "error" });
    };
    document.addEventListener("visibilitychange", actualizar);
    window.addEventListener("online", actualizar);
    window.addEventListener("offline", sinConexion);
    timer = setTimeout(actualizar, actualizarCadaMs);
    return () => {
      cancelado = true;
      clearTimeout(timer);
      consulta?.abort();
      document.removeEventListener("visibilitychange", actualizar);
      window.removeEventListener("online", actualizar);
      window.removeEventListener("offline", sinConexion);
    };
  }, [activa]);

  const contexto = {
    disponible: "En primer plano",
    sin_medicion: "Sin medición",
    muestra_insuficiente: "Muestra insuficiente",
    desactivado: "Sin medición",
    error: "No disponible",
  }[valor.estado];

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          {valor.estado === "disponible" && <span className="size-2 shrink-0 rounded-full bg-brand-light" aria-hidden="true" />}
          Activos ahora
        </h2>
        <InfoMetrica titulo="Activos ahora">
          Cuentas externas y del equipo con VICINO en primer plano. Cada cuenta se cuenta una vez. Si se pierde la conexión, la última señal vence automáticamente.
        </InfoMetrica>
      </div>
      <div className="flex min-w-0 items-baseline justify-between gap-2" role="status">
      <p className="text-[2.625rem] font-heading font-semibold leading-none tracking-tight tabular-nums">
        {valor.estado === "disponible" ? formato.format(valor.total) : "—"}
      </p>
      <p className="text-right text-xs text-muted-foreground">{contexto}</p>
      </div>
    </>
  );
}
