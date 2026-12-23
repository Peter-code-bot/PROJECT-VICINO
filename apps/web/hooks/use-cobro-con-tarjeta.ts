"use client";

import { useEffect, useState } from "react";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { createClient } from "@/lib/supabase/client";

/**
 * Si quien vende ya puede cobrar con tarjeta. Con los pagos apagados, o sin
 * vendedor (`null`), no pregunta nada; mientras no se sabe, o si falla, es que no.
 */
export function useCobroConTarjeta(vendedorId: string | null): boolean {
  const [activo, setActivo] = useState(false);
  const deQuien = pagosHabilitado() ? vendedorId : null;

  useEffect(() => {
    if (!deQuien) return;
    let vigente = true;
    void (async () => {
      // La RLS solo deja ver la fila propia; el filtro por user_id es explicito igual.
      const { data } = await createClient().from("pagos_cuentas_vendedor")
        .select("habilitado_piloto, estado, puede_cobrar").eq("user_id", deQuien).maybeSingle();
      if (vigente) setActivo(data?.habilitado_piloto === true && data.estado === "activa" && data.puede_cobrar);
    })();
    return () => {
      vigente = false;
    };
  }, [deQuien]);

  return deQuien !== null && activo;
}
