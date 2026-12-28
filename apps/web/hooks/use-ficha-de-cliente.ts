"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ContextoChat } from "@/lib/chat/contexto";
import { FICHA_VACIA, guardarFicha, leerFicha, leerFichas, type FichaDeCliente } from "@/lib/chat/ficha-de-cliente";

/**
 * La ficha del cliente de este chat. Con `clienteId` en null (quien compra, o
 * un chat sin la otra persona) no pide nada.
 */
export function useFichaDeCliente({ supabase, userId, clienteId }: ContextoChat & { clienteId: string | null }) {
  const [ficha, setFicha] = useState<FichaDeCliente | null>(null);
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [abierta, setAbierta] = useState(false);
  // Las etiquetas de sus demas clientes, para no escribirlas otra vez. Se piden al abrir la hoja.
  const [usadas, setUsadas] = useState<string[][]>([]);
  const enCurso = useRef(false);
  const contexto = useMemo(() => ({ supabase, userId }), [supabase, userId]);

  const cargar = useCallback(async () => {
    if (!clienteId) return;
    setError("");
    const r = await leerFicha(contexto, clienteId).catch(() => null);
    if (r?.ok) setFicha(r.datos);
    else setError(r?.error ?? "No pudimos cargar tus etiquetas. Inténtalo de nuevo.");
  }, [contexto, clienteId]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- lee de la base al abrir el chat
  useEffect(() => { void cargar(); }, [cargar]);

  async function guardar(nueva: FichaDeCliente): Promise<boolean> {
    if (!clienteId || enCurso.current) return false;
    enCurso.current = true;
    setGuardando(true);
    setError("");
    const r = await guardarFicha(contexto, clienteId, nueva, ficha ?? FICHA_VACIA).catch(() => null);
    enCurso.current = false;
    setGuardando(false);
    if (!r?.ok) {
      if (r?.ahora) setFicha(r.ahora);
      setError(r?.error ?? "No pudimos guardar tus cambios. Inténtalo de nuevo.");
      return false;
    }
    setFicha(nueva);
    return true;
  }

  return {
    ficha: ficha ?? FICHA_VACIA,
    lista: ficha !== null,
    error, guardando, abierta, usadas, cargar, guardar,
    abrir: () => {
      setAbierta(true);
      if (ficha === null) void cargar();
      // Las sugerencias son una ayuda: si no llegan, la hoja sirve igual.
      void leerFichas(contexto).then((r) => { if (r.ok) setUsadas([...r.datos.values()].map((f) => f.etiquetas)); }).catch(() => {});
    },
    cerrar: () => {
      setAbierta(false);
      setError("");
    },
  };
}

export type FichaDelChat = ReturnType<typeof useFichaDeCliente>;
