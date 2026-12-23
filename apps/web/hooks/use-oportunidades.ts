"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RequestCardData } from "@/components/solicitudes/request-card";
import { useSessionUI } from "@/components/layout/session-data-provider";
import { reportarError } from "@/lib/observability/reportar";
import { categoriasQueVende, oportunidadesDeVenta } from "@/lib/solicitudes/oportunidades";
import { createClient } from "@/lib/supabase/client";
import { useRefreshSignal, type RequestZone } from "./use-request-page";

/**
 * Las solicitudes que piden lo que esta cuenta ya vende. `requests` es null mientras no se sabe, y tambien
 * para quien no vende: a esa persona no se le ensena nada, ni siquiera que algo fallo.
 */
export function useOportunidades(zone: RequestZone, userId: string) {
  const [guardadas, guardar] = useSessionUI<RequestCardData[] | null>(`request-oportunidades:${zone.cacheScope}`, null);
  const guardarRef = useRef(guardar);
  const [requests, setRequests] = useState(guardadas);
  const [error, setError] = useState(false);
  const vuelta = useRef(0);
  const { lat, lng, radius } = zone;
  const pedir = useCallback(async () => {
    const esta = ++vuelta.current;
    const vigente = () => esta === vuelta.current;
    const supabase = createClient();
    let vende = false;
    try {
      const categorias = await categoriasQueVende(supabase, userId);
      vende = categorias.length > 0;
      const nuevas = vende ? await oportunidadesDeVenta(supabase, userId, { lat, lng, radius }, categorias) : [];
      if (!vigente()) return;
      setError(false);
      setRequests(nuevas);
      guardarRef.current(nuevas);
    } catch (motivo) {
      if (!vigente()) return;
      reportarError(motivo, { tags: { surface: "solicitudes", query: "oportunidades" } });
      // Lo que ya se veia se queda; useOportunidades solo dice que fallo si no hay nada que ensenar.
      setError(vende);
    }
  }, [lat, lng, radius, userId]);
  useRefreshSignal(pedir);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- todo lo que cambia lo cambia al llegar la respuesta, no aqui
    void pedir();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- es un contador, no un nodo: subirlo descarta lo que llegue tarde
    return () => { vuelta.current++; };
  }, [pedir]);
  return { requests, error, retry: pedir };
}
