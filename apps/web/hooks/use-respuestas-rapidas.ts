"use client";

import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { ContextoChat } from "@/lib/chat/contexto";
import {
  borrarRespuesta,
  buscarRespuestas,
  busquedaConBarra,
  enOrden,
  guardarRespuesta,
  leerRespuestas,
  limpiarBorrador,
  ponerEnLaCaja,
  type BorradorDeRespuesta,
  type RespuestaRapida,
} from "@/lib/chat/respuestas-rapidas";

const NINGUNA: RespuestaRapida[] = [];

/**
 * Las respuestas rapidas de la cuenta de este chat y como llegan a la caja.
 *
 * Se piden hasta que hacen falta: al abrir la hoja o al escribir «/». Un chat
 * donde nadie las usa no hace ninguna consulta de mas.
 */
export function useRespuestasRapidas({ supabase, userId, caja, escribir, cajaRef }: ContextoChat & {
  caja: string;
  escribir: (texto: string) => void;
  cajaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [lista, setLista] = useState<RespuestaRapida[] | null>(null);
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [abierta, setAbierta] = useState(false);
  // La llave de la hoja. Al poner una, la hoja se quita sin su salida de 220 ms: al irse devuelve el foco a su boton, y se lo quitaba a la caja.
  const [puestas, setPuestas] = useState(0);
  // Escape cierra las sugerencias de lo que hay escrito; con otra letra vuelven.
  const [descartado, setDescartado] = useState<string | null>(null);
  const [marcada, setMarcada] = useState({ caja: "", indice: 0 });
  const enCurso = useRef(false);
  // El estado llega hasta la siguiente pintada: dos toques seguidos en «Guardar» guardarian dos veces.
  const guardando = useRef(false);
  const contexto = useMemo(() => ({ supabase, userId }), [supabase, userId]);

  const cargar = useCallback(async () => {
    if (enCurso.current) return;
    enCurso.current = true;
    setCargando(true);
    setError("");
    const r = await leerRespuestas(contexto).catch(() => ({ ok: false as const, error: "No pudimos cargar tus respuestas. Inténtalo de nuevo." }));
    enCurso.current = false;
    setCargando(false);
    if (r.ok) setLista(r.datos);
    else setError(r.error);
  }, [contexto]);

  const buscado = busquedaConBarra(caja);
  const buscando = buscado !== null && descartado !== caja;
  const sugeridas = useMemo(
    () => (buscando && lista ? buscarRespuestas(lista, buscado) : NINGUNA),
    [buscando, lista, buscado],
  );
  // La marcada vuelve a la primera con cada letra.
  const indice = marcada.caja === caja ? Math.min(marcada.indice, Math.max(sugeridas.length - 1, 0)) : 0;
  const noCargaron = buscando && lista === null && !cargando && error !== "";

  /** La pone en la caja y NO la envia. Devuelve false si no cabe. */
  function insertar(respuesta: RespuestaRapida): boolean {
    const queda = ponerEnLaCaja(caja, respuesta.texto);
    if (queda === null) {
      setError("No cabe: con lo que ya escribiste, el mensaje pasa de 2,000 caracteres.");
      return false;
    }
    setError("");
    escribir(queda);
    // Una respuesta que empieza con «/» no vuelve a abrir la busqueda.
    setDescartado(queda);
    setAbierta(false);
    setPuestas((n) => n + 1);
    requestAnimationFrame(() => cajaRef.current?.focus());
    return true;
  }

  function alEscribir(texto: string) {
    escribir(texto);
    if (descartado !== null && texto !== descartado) setDescartado(null);
    // Si fallaron, no se piden otra vez con cada letra: solo al empezar otra busqueda.
    if (busquedaConBarra(texto) !== null && lista === null && (!error || texto === "/")) void cargar();
  }

  function alTeclear(evento: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter tambien confirma una palabra en los teclados que la componen (chino, japones).
    // 229: el de Safari, que al cerrarla ya no trae isComposing.
    if (!buscando || evento.nativeEvent.isComposing || evento.keyCode === 229) return;
    // Mayus+Enter baja de renglon, como en cualquier mensaje.
    if (evento.key === "Enter" && evento.shiftKey) return;
    // «/hola» y Enter antes de que lleguen, o si no llegaron: se esperan o se vuelven a pedir, para no mandarle «/hola» al
    // cliente. El boton de enviar si lo manda, y Escape deja de buscar.
    if (evento.key === "Enter" && lista === null) {
      evento.preventDefault();
      void cargar();
      return;
    }
    if (sugeridas.length === 0 && !(noCargaron && evento.key === "Escape")) return;
    if (evento.key === "Enter") {
      evento.preventDefault();
      insertar(sugeridas[indice]!);
    } else if (evento.key === "ArrowDown" || evento.key === "ArrowUp") {
      evento.preventDefault();
      const paso = evento.key === "ArrowDown" ? 1 : -1;
      setMarcada({ caja, indice: (indice + paso + sugeridas.length) % sugeridas.length });
    } else if (evento.key === "Escape") {
      evento.preventDefault();
      setDescartado(caja);
    }
  }

  async function conCandado<T extends { ok: boolean }>(accion: () => Promise<T & { error?: string }>, generico: string): Promise<T | null> {
    if (guardando.current) return null;
    guardando.current = true;
    setOcupado(true);
    setError("");
    try {
      const r = await accion();
      if (!r.ok) setError(r.error ?? generico);
      return r.ok ? r : null;
    } catch {
      setError(generico);
      return null;
    } finally {
      guardando.current = false;
      setOcupado(false);
    }
  }

  async function guardar(borrador: BorradorDeRespuesta, id: string | null): Promise<boolean> {
    const limpio = limpiarBorrador(borrador);
    if (!limpio.nombre || !limpio.texto) {
      setError("Ponle nombre y texto a tu respuesta.");
      return false;
    }
    const r = await conCandado(async () => {
      const intento = await guardarRespuesta(contexto, limpio, id);
      // Se quita de la lista: la hoja pasa a «Nueva respuesta» con lo escrito, y el siguiente «Guardar» la crea.
      if (!intento.ok && intento.yaNoExiste) setLista((antes) => (antes ?? []).filter((x) => x.id !== id));
      return intento;
    }, "No pudimos guardar tu respuesta. Inténtalo de nuevo.");
    if (!r || !r.ok) return false;
    setLista((antes) => enOrden([...(antes ?? []).filter((x) => x.id !== r.datos.id), r.datos]));
    return true;
  }

  async function borrar(id: string): Promise<boolean> {
    const r = await conCandado(() => borrarRespuesta(contexto, id), "No pudimos borrar tu respuesta. Inténtalo de nuevo.");
    if (!r) return false;
    setLista((antes) => (antes ?? []).filter((x) => x.id !== id));
    return true;
  }

  return {
    lista, error, cargando, ocupado, abierta, puestas, sugeridas, indice, noCargaron, insertar, guardar, borrar, cargar, alEscribir, alTeclear,
    limpiarError: () => setError(""),
    abrir: () => {
      setAbierta(true);
      if (lista === null) void cargar();
    },
    cerrar: () => {
      setAbierta(false);
      setError("");
    },
  };
}

export type RespuestasDelChat = ReturnType<typeof useRespuestasRapidas>;
