"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cancelSale, confirmSale, respondPurchaseIntent } from "@/app/(marketplace)/chat/actions";
import { esAccionDeOtraVersion } from "@/lib/accion-de-otra-version";
import { recordarCierrePorFuera, SESION_CERRADA } from "@/lib/auth/aviso-de-cierre";
import { avisoDelIntento, trasLeer, type Intento, type Intentos } from "@/lib/chat/intento-de-respuesta";
import { leerOperaciones } from "@/lib/chat/leer-operaciones";
import {
  mergeOperations, terminoAlReves,
  type ChatOperation, type OperationAction, type OperationCursor, type OperationProposal,
} from "@/lib/chat/operations";
import { traducirError } from "@/lib/errores/traducir";
import { reintentoSolo, type ReintentoSolo } from "@/lib/net/reintento-solo";
import { MENSAJE_OTRA_VERSION } from "@/lib/sin-lanzar";

type Restoration = { ids: string[]; cursor: OperationCursor | null } | null;
const keyFor = (op: ChatOperation) => op.intentMessageId ?? op.saleId ?? op.id;

export function useChatOperations(chatId: string, messageIds: string[], restoration: Restoration = null, enabled = true) {
  const [operations, setOperations] = useState<ChatOperation[]>([]);
  const [historyIds, setHistoryIds] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState<OperationCursor | null>(null);
  const paginationCursor = useRef<OperationCursor | null>(null);
  const updateCursor = useCallback((value: OperationCursor | null) => { paginationCursor.current = value; setNextCursor(value); }, []);
  const [ready, setReady] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [intentos, setIntentos] = useState<Intentos>({});
  const ids = useRef(messageIds);
  const known = useRef<ChatOperation[]>([]);
  const mounted = useRef(false);
  const allowed = useRef(enabled);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const refreshing = useRef<Promise<boolean> | null>(null);
  /** La lectura que va en camino, para poder cortarla. */
  const enCamino = useRef<AbortController | null>(null);
  const reintento = useRef<ReintentoSolo | null>(null);
  /** `refresh`, para que ella misma pueda volver a pedirse. */
  const recuperar = useRef<() => void>(() => undefined);
  const again = useRef(false);
  const paging = useRef(false);
  const mutationLocks = useRef(new Set<string>());
  const revision = useRef(0);
  const restore = useRef<Restoration>(null);
  const initialized = useRef(false);
  const messageKey = messageIds.join(",");
  const restorationKey = JSON.stringify(restoration);

  const leer = useCallback(async (pedido: Omit<Parameters<typeof leerOperaciones>[0], "chatId">) => {
    const corte = new AbortController();
    enCamino.current = corte;
    const pagina = await leerOperaciones({ chatId, ...pedido }, corte);
    // Quien contesta ya borro la sesion: si de aqui se va a otra pantalla, la de entrar no sabria por que.
    if (pagina.error === SESION_CERRADA) recordarCierrePorFuera();
    return pagina;
  }, [chatId]);

  const refresh = useCallback((): Promise<boolean> => {
    again.current = true;
    if (refreshing.current) return refreshing.current;
    reintento.current?.parar();
    const run = async () => {
      let succeeded = false;
      let sinAcceso = false;
      try {
        do {
          again.current = false; succeeded = false;
          if (!mounted.current || !allowed.current) return false;
          const version = revision.current;
          const first = await leer({ limit: 20 });
          if (!mounted.current || !allowed.current) return false;
          if (first.error) { sinAcceso = first.sinAcceso === true; throw new Error(first.error); }
          const wanted = [...new Set([...ids.current, ...(restore.current?.ids ?? []), ...known.current.map(op => op.saleId ?? op.intentMessageId ?? op.id)])];
          let received = first.items;
          for (let offset = 0; offset < wanted.length; offset += 100) {
            const batch = await leer({ ids: wanted.slice(offset, offset + 100), limit: 100 });
            if (!mounted.current || !allowed.current) return false;
            if (batch.error) throw new Error(batch.error);
            received = mergeOperations(received, batch.items);
          }
          if (version !== revision.current) { again.current = true; continue; }
          const restored = restore.current;
          restore.current = null;
          const previousKeys = new Set(known.current.map(keyFor));
          known.current = received;
          setOperations(received);
          setHistoryIds(previous => [...new Set([...first.items.map(keyFor), ...(restored?.ids ?? []), ...previous])].filter(id => received.some(op => keyFor(op) === id)));
          if (restored) updateCursor(restored.cursor);
          else if (!initialized.current) updateCursor(first.nextCursor);
          else if (first.nextCursor && first.items.length > 0 && !previousKeys.has(keyFor(first.items[first.items.length - 1]!))) {
            // More than a page of new requests may arrive after an exhausted history.
            // Reopen only the unseen gap; a routine refresh must preserve exhaustion.
            updateCursor(first.nextCursor);
          }
          initialized.current = true;
          setIntentos(previous => trasLeer(previous, key => received.find(op => keyFor(op) === key)));
          setError(null); setReady(true); succeeded = true;
          reintento.current?.exito();
        } while (again.current && mounted.current && allowed.current);
      } catch (cause) {
        if (mounted.current && allowed.current) {
          setError(traducirError(cause, "No se pudo comprobar el estado. Reintenta.")); setReady(false);
          if (sinAcceso) setIntentos(previous => trasLeer(previous, () => undefined));
          else reintento.current?.fallo();
        }
      }
      return succeeded;
    };
    // Pagination and reconciliation share one queue: no late page can overwrite a newer refresh.
    const promise = queue.current.then(run, run);
    queue.current = promise.catch(() => false);
    refreshing.current = promise.finally(() => { refreshing.current = null; if (again.current && mounted.current && allowed.current) recuperar.current(); });
    return refreshing.current;
  }, [leer, updateCursor]);
  /** La persona no espera a una lectura que se quedo colgada: se corta, y en ese momento sale otra. */
  const actualizar = useCallback(() => { enCamino.current?.abort(); void refresh(); }, [refresh]);

  useEffect(() => { restore.current = JSON.parse(restorationKey); }, [restorationKey]);
  useEffect(() => {
    mounted.current = true;
    const recover = () => { void refresh(); };
    const solo = reintentoSolo(recover);
    reintento.current = solo; recuperar.current = recover;
    window.addEventListener("online", recover); window.addEventListener("focus", recover);
    return () => { mounted.current = false; revision.current++; enCamino.current?.abort(); solo.parar(); window.removeEventListener("online", recover); window.removeEventListener("focus", recover); };
  }, [refresh]);
  useEffect(() => {
    allowed.current = enabled;
    revision.current++;
    if (!enabled) {
      reintento.current?.parar();
      known.current = []; initialized.current = false;
      queueMicrotask(() => { if (mounted.current && !allowed.current) { setOperations([]); setHistoryIds([]); setReady(false); updateCursor(null); } });
      return;
    }
    ids.current = messageKey ? messageKey.split(",") : [];
    void refresh();
  }, [messageKey, restorationKey, enabled, refresh, updateCursor]);

  const loadMore = useCallback(async () => {
    if (!paginationCursor.current || paging.current || !allowed.current) return;
    paging.current = true; setLoadingMore(true);
    const run = async () => {
      if (!mounted.current || !allowed.current) return;
      const cursor = paginationCursor.current;
      if (!cursor) return;
      const version = revision.current;
      try {
        const page = await leer({ cursor, limit: 20 });
        if (!mounted.current || !allowed.current) return;
        if (page.error) throw new Error(page.error);
        if (version !== revision.current) { void refresh(); return; }
        known.current = mergeOperations(known.current, page.items);
        setOperations(known.current);
        setHistoryIds(previous => [...new Set([...previous, ...page.items.map(keyFor)])]);
        updateCursor(page.nextCursor); setError(null);
      } catch (cause) { if (mounted.current && allowed.current) setError(traducirError(cause, "No se pudo cargar la siguiente página.")); }
    };
    const promise = queue.current.then(run, run);
    queue.current = promise.catch(() => undefined);
    try { await promise; } finally { paging.current = false; if (mounted.current) setLoadingMore(false); }
  }, [leer, refresh, updateCursor]);

  const mutate = useCallback(async (op: ChatOperation, action: OperationAction, proposal?: OperationProposal) => {
    const key = keyFor(op);
    if (!allowed.current || mutationLocks.current.has(key)) return false;
    const anotar = (intento?: Intento) => { if (mounted.current && allowed.current) setIntentos(previous => ({ ...previous, [key]: intento })); };
    /** `texto`: por que dijo que no el servidor. null: no se sabe si la guardo. */
    const noSalio = async (texto: string | null) => {
      // Una lectura que ya venia en camino no sabe de este intento: se descarta.
      revision.current++;
      anotar(texto === null ? { paso: "sin_respuesta", accion: action } : { paso: "negado", texto });
      await refresh();
      const quedo = known.current.find(actual => keyFor(actual) === key);
      if (texto !== null && quedo && terminoAlReves(action, quedo.status)) anotar({ paso: "negado", texto, explicaElCierre: true });
      return false;
    };
    mutationLocks.current.add(key); revision.current++;
    setPending(new Set(mutationLocks.current)); anotar();
    try {
      const result: { success?: boolean; error?: string; code?: string } = action === "accept" && op.intentMessageId
        ? await respondPurchaseIntent({ messageId: op.intentMessageId, action: "aceptar", ...proposal })
        : action === "reject" && !op.saleId && op.intentMessageId ? await respondPurchaseIntent({ messageId: op.intentMessageId, action: "rechazar" })
          : action === "confirm" && op.saleId ? await confirmSale(op.saleId)
            : action === "reject" && op.saleId ? await cancelSale(op.saleId, "Operación cerrada desde el chat")
              : { error: "Esta acción ya no está disponible." };
      if (!result.error) {
        const checked = await refresh();
        if (!checked) anotar({ paso: "guardado" });
        return checked;
      }
      // UNAVAILABLE: el servidor tampoco supo si se guardo.
      return await noSalio(result.code === "UNAVAILABLE" ? null : traducirError(result.error, "No se pudo guardar tu respuesta. Vuelve a intentarlo."));
    } catch (cause) {
      return await noSalio(esAccionDeOtraVersion(cause) ? MENSAJE_OTRA_VERSION : null);
    } finally { mutationLocks.current.delete(key); if (mounted.current) setPending(new Set(mutationLocks.current)); }
  }, [refresh]);

  const errorFor = (op: ChatOperation): string | undefined => avisoDelIntento(intentos[keyFor(op)], op, ready);

  return { operations: enabled ? operations : [], history: enabled ? historyIds.flatMap(id => operations.find(op => keyFor(op) === id) ?? []) : [],
    ready: enabled && ready, error, nextCursor: enabled ? nextCursor : null, loadingMore, refresh, actualizar, loadMore, mutate,
    reveal: (op: ChatOperation) => setHistoryIds(previous => [...new Set([...previous, keyFor(op)])]),
    isPending: (op: ChatOperation) => pending.has(keyFor(op)), errorFor };
}
