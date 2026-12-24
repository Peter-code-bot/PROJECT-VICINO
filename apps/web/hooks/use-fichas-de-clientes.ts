"use client";

import { useEffect, useState } from "react";
import { leerFichas, type FichaDeCliente } from "@/lib/chat/ficha-de-cliente";
import { createClient } from "@/lib/supabase/client";

const NINGUNA: ReadonlyMap<string, FichaDeCliente> = new Map();

/**
 * Las fichas de los clientes de la cuenta activa, para la lista de chats. A
 * quien no vende en ninguno de sus chats no se le piden. Si fallan, la lista
 * sale sin etiquetas: el error ya se reporto y no estorba a leer mensajes.
 */
export function useFichasDeClientes(userId: string, vende: boolean): ReadonlyMap<string, FichaDeCliente> {
  const [leidas, setLeidas] = useState<{ userId: string; fichas: ReadonlyMap<string, FichaDeCliente> } | null>(null);
  useEffect(() => {
    if (!vende || !userId) return;
    let vigente = true;
    void leerFichas({ supabase: createClient(), userId })
      .then((r) => { if (vigente && r.ok) setLeidas({ userId, fichas: r.datos }); })
      .catch(() => {});
    return () => { vigente = false; };
  }, [userId, vende]);
  // Al cambiar de cuenta, las de la anterior no se enseñan ni un instante.
  return leidas?.userId === userId ? leidas.fichas : NINGUNA;
}
