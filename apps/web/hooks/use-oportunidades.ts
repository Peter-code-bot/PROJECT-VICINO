"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RequestCardData } from "@/components/solicitudes/request-card";
import { useSessionUI } from "@/components/layout/session-data-provider";
import { esFalloDeRed } from "@/lib/net/fallo-de-red";
import { reportarError } from "@/lib/observability/reportar";
import { categoriasQueVende, oportunidadesDeVenta } from "@/lib/solicitudes/oportunidades";
import { createClient } from "@/lib/supabase/client";
import { useRefreshSignal, type RequestZone } from "./use-request-page";

/**
 * Las solicitudes que piden lo que esta cuenta ya vende. `requests` es null mientras no se sabe, y tambien
 * para quien no vende: a esa persona no se le ensena nada, ni siquiera que algo fallo.
 *
 * `esVendedor` llega con la pagina, antes que nada de esto: con el se aparta el lugar de la fila desde el
 * principio, para que no empuje la lista al llegar. Si al volver ya se sabe que no hay nada, no se aparta,
 * y un fallo tampoco la mete.
 */
export function useOportunidades(zone: RequestZone, userId: string, esVendedor = false) {
  const [guardadas, guardar] = useSessionUI<RequestCardData[] | null>(`request-oportunidades:${zone.cacheScope}`, null);
  const guardarRef = useRef(guardar);
  const [requests, setRequests] = useState(guardadas);
  const [sinSaber] = useState(guardadas === null);
  const [vende, setVende] = useState(esVendedor);
  const [cargando, setCargando] = useState(true);
  const [fallo, setFallo] = useState(false);
  const vuelta = useRef(0);
  const { lat, lng, radius } = zone;
  const pedir = useCallback(async () => {
    const esta = ++vuelta.current;
    const vigente = () => esta === vuelta.current;
    const supabase = createClient();
    try {
      const categorias = await categoriasQueVende(supabase, userId);
      if (!vigente()) return;
      if (categorias.length > 0) setVende(true);
      const nuevas = categorias.length > 0 ? await oportunidadesDeVenta(supabase, userId, { lat, lng, radius }, categorias) : [];
      if (!vigente()) return;
      setFallo(false);
      setCargando(false);
      setRequests(nuevas);
      guardarRef.current(nuevas);
    } catch (motivo) {
      if (!vigente()) return;
      if (!esFalloDeRed(motivo)) reportarError(motivo, { tags: { surface: "solicitudes", query: "oportunidades" } });
      // Lo que ya se veia se queda; la fila solo dice que fallo si no hay nada que ensenar.
      setFallo(true);
      setCargando(false);
    }
  }, [lat, lng, radius, userId]);
  useRefreshSignal(pedir);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- todo lo que cambia lo cambia al llegar la respuesta, no aqui
    void pedir();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- es un contador, no un nodo: subirlo descarta lo que llegue tarde
    return () => { vuelta.current++; };
  }, [pedir]);
  const retry = () => { setCargando(true); void pedir(); };
  const reservada = sinSaber && vende;
  return { requests, error: fallo && reservada, cargando, reservada, retry };
}
