"use client";

import { useEffect, useState } from "react";
import { leerUnidadDePrecio } from "@/lib/precio/leer-unidades";
import { textoDeUnidad } from "@/lib/precio/unidad-del-precio";

/**
 * « por mes», junto al precio de la barra del producto. El producto puede cambiar con el chat abierto, así que se lee
 * aquí, una vez por cada uno. Mientras llega, o si no se pudo leer, el precio se ve solo.
 */
export function UnidadEnElChat({ supabase, productoId }: { supabase: Parameters<typeof leerUnidadDePrecio>[0]; productoId: string }) {
  const [unidad, setUnidad] = useState<string | null>();

  useEffect(() => {
    let vigente = true;
    void leerUnidadDePrecio(supabase, productoId).then((leida) => {
      if (vigente) setUnidad(leida);
    });
    return () => { vigente = false; };
  }, [supabase, productoId]);

  return textoDeUnidad(unidad);
}
