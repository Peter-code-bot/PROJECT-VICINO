"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { appendRequestPage, decodeRequestPage, refreshRequestPage, REQUEST_PAGE_SIZE, REQUEST_REFRESH_MAX, type RequestCursor, type RequestPage } from "@/lib/solicitudes/request-feed";
import { useSessionUI } from "@/components/layout/session-data-provider";

export interface RequestZone { lat: number; lng: number; radius: number; cacheScope?: string }
const EMPTY_PAGE: RequestPage = { requests: [], cursor: null, hasMore: false };

/** Llama a `refresh` al jalar para actualizar y al volver a la app. */
export function useRefreshSignal(refresh: () => void) {
  useEffect(() => {
    const invalidated = (event: Event) => { if ((event as CustomEvent).detail !== "/api/session/chats") refresh(); };
    const resumed = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("vicino:data-invalidated", invalidated);
    document.addEventListener("visibilitychange", resumed);
    return () => {
      window.removeEventListener("vicino:data-invalidated", invalidated);
      document.removeEventListener("visibilitychange", resumed);
    };
  }, [refresh]);
}

/** Each mounted scope owns its cursor. Cleanup fences out late responses. */
export function useRequestPage(zone: RequestZone, category: string | null) {
  const [saved, save] = useSessionUI<RequestPage | null>(`request-page:${zone.cacheScope ?? `${zone.lat}:${zone.lng}:${zone.radius}`}:${category ?? "all"}`, null);
  const restored = useRef(saved);
  const saveRef = useRef(save);
  const [page, setPage] = useState<RequestPage>(saved ?? EMPTY_PAGE);
  const [loading, setLoading] = useState(!saved);
  const [error, setError] = useState(false);
  const loaded = useRef(page);
  const generation = useRef(0);
  const busy = useRef(false);
  const { lat, lng, radius } = zone;
  const ask = useCallback((from: RequestCursor | null, size: number) => createClient().rpc("feed_nearby_requests_v2", {
    user_lat: lat, user_lng: lng, radius_meters: Math.max(1000, Math.min(50000, radius)),
    cat_slug: category ?? undefined, result_limit: size + 1,
    cursor_time: from?.created_at, cursor_id: from?.id,
  }), [lat, lng, radius, category]);
  const show = useCallback((next: RequestPage) => { loaded.current = next; setPage(next); saveRef.current(next); }, []);
  const fetchPage = useCallback(async (reset = false) => {
    if (busy.current && !reset) return;
    if (reset) { generation.current++; loaded.current = EMPTY_PAGE; setPage(EMPTY_PAGE); }
    const currentGeneration = generation.current;
    busy.current = true;
    setLoading(true);
    setError(false);
    try {
      const { data, error: rpcError } = await ask(loaded.current.cursor, REQUEST_PAGE_SIZE);
      if (currentGeneration !== generation.current) return;
      if (rpcError || !data) { setError(true); return; }
      const next = decodeRequestPage(data);
      show({ ...next, requests: appendRequestPage(loaded.current.requests, next.requests) });
    } catch {
      if (currentGeneration === generation.current) setError(true);
    } finally {
      if (currentGeneration === generation.current) { busy.current = false; setLoading(false); }
    }
  }, [ask, show]);
  /** Vuelve a pedir lo que ya se ve, sin quitarlo mientras llega. Si falla, se queda como estaba. */
  const refresh = useCallback(async () => {
    if (busy.current) return;
    const currentGeneration = ++generation.current;
    const size = Math.min(REQUEST_REFRESH_MAX, Math.max(REQUEST_PAGE_SIZE, loaded.current.requests.length));
    try {
      const { data } = await ask(null, size);
      // Si mientras tanto tocaron «Cargar mas», manda lo que pidio la persona.
      if (!data || busy.current || currentGeneration !== generation.current) return;
      show(refreshRequestPage(loaded.current, decodeRequestPage(data, size)));
      setError(false);
    } catch { /* Sin red: lo guardado sigue a la vista y se vuelve a intentar a la siguiente señal. */ }
  }, [ask, show]);
  useRefreshSignal(refresh);
  useEffect(() => {
    void (restored.current ? refresh() : fetchPage(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scalar request sequence, not a DOM ref; invalidate late responses on cleanup.
    return () => { generation.current++; busy.current = false; };
  }, [fetchPage, refresh]);
  return { requests: page.requests, loading, error, hasMore: page.hasMore, loadMore: () => fetchPage(), retry: () => fetchPage(page.requests.length === 0) };
}
