"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSessionUI } from "@/components/layout/session-data-provider";
import { esFalloDeRed } from "@/lib/net/fallo-de-red";
import { reportarError } from "@/lib/observability/reportar";
import { misSolicitudes, type MiSolicitud } from "@/lib/solicitudes/mis-solicitudes";
import { REQUEST_PAGE_SIZE } from "@/lib/solicitudes/request-feed";
import { createClient } from "@/lib/supabase/client";
import { useRefreshSignal } from "./use-request-page";

/** `pedidas`: cuántas se pidieron para tener esta lista. */
interface Lista { solicitudes: MiSolicitud[]; hayMas: boolean; pedidas: number }

/**
 * Las solicitudes de esta cuenta. Lo que ya se vio sale enseguida y se vuelve a pedir sin quitarlo; si eso
 * falla se queda como estaba. `error` y `cargando` solo hablan de lo que la persona está esperando: la primera
 * vez, o las que pidió con «Cargar más». Al publicar otra cambia `revision`.
 */
export function useMisSolicitudes(userId: string, revision: number) {
  const [lista, ponerLista] = useSessionUI<Lista | null>(`mis-solicitudes:${userId}`, null);
  const poner = useRef(ponerLista);
  const [pedidas, setPedidas] = useState(lista?.pedidas ?? REQUEST_PAGE_SIZE);
  const [fallo, setFallo] = useState(false);
  const vuelta = useRef(0);
  const pedir = useCallback(async () => {
    const esta = ++vuelta.current;
    try {
      const nueva = await misSolicitudes(createClient(), userId, pedidas);
      if (esta !== vuelta.current) return;
      setFallo(false);
      poner.current({ ...nueva, pedidas });
    } catch (motivo) {
      if (esta !== vuelta.current) return;
      if (!esFalloDeRed(motivo)) reportarError(motivo, { tags: { surface: "solicitudes", query: "mis_solicitudes" } });
      setFallo(true);
    }
  }, [userId, pedidas]);
  useRefreshSignal(pedir);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- todo lo que cambia lo cambia al llegar la respuesta, no aqui
    void pedir();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- es un contador, no un nodo: subirlo descarta lo que llegue tarde
    return () => { vuelta.current++; };
  }, [pedir, revision]);
  const esperando = lista === null || lista.pedidas < pedidas;
  return {
    solicitudes: lista?.solicitudes ?? null,
    hayMas: lista?.hayMas ?? false,
    cargando: esperando && !fallo,
    error: esperando && fallo,
    cargarMas: () => { setFallo(false); setPedidas(pedidas + REQUEST_PAGE_SIZE); },
    reintentar: () => { setFallo(false); void pedir(); },
  };
}
