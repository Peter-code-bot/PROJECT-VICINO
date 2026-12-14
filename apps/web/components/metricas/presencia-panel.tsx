"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { presenciaSchema, type PresenciaPanel as EstadoPresencia } from "@/lib/admin/actividad-panel";
import { InfoMetrica } from "./info-metrica";

const formato = new Intl.NumberFormat("es-MX");
const actualizarCadaMs = 25_000;

function puedeConsultar(estado: EstadoPresencia["estado"]) {
  return estado !== "desactivado" && estado !== "requiere_verificacion";
}

export function PresenciaPanel({ inicial }: { inicial: EstadoPresencia }) {
  const [dato, setDato] = useState<EstadoPresencia | null>(null);
  const estado = inicial.estado;
  const valor = puedeConsultar(estado) ? dato ?? inicial : inicial;

  useEffect(() => {
    if (!puedeConsultar(estado)) return;
    const cliente = createClient();
    let timer: ReturnType<typeof setTimeout>;
    let consulta: AbortController | undefined;
    let cancelado = false;

    async function actualizar() {
      clearTimeout(timer);
      if (consulta || document.visibilityState !== "visible" || !navigator.onLine) return;
      const actual = new AbortController();
      consulta = actual;
      try {
        const { data, error } = await cliente.rpc("obtener_presencia_panel").abortSignal(actual.signal);
        if (cancelado || actual.signal.aborted) return;
        const resultado = presenciaSchema.safeParse(data);
        setDato(error || !resultado.success ? { estado: "error" } : resultado.data);
      } catch {
        if (!cancelado && !actual.signal.aborted) setDato({ estado: "error" });
      } finally {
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
  }, [estado]);

  const contexto = {
    disponible: "Último minuto",
    sin_medicion: "Sin medición",
    muestra_insuficiente: "Muestra insuficiente",
    desactivado: "Sin medición",
    requiere_verificacion: "Requiere segundo factor",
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
          Cuentas externas únicas con VICINO en primer plano durante el último minuto. Los grupos pequeños se ocultan para proteger la privacidad.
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
