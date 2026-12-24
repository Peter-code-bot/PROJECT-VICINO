"use client";

import { useState, type ComponentType } from "react";
import { SkeletonRejilla } from "@/components/shared/loading-skeletons";
import { reportarError } from "@/lib/observability/reportar";

type Bajar<P> = () => Promise<ComponentType<P>>;

/**
 * Lo que recibe `dynamic` para bajar una pestaña. Si el archivo no llega, en su lugar queda un aviso con «Reintentar».
 *
 * React guarda el primer fallo de una pieza diferida y ya no la vuelve a pedir: sin señal un instante, la página
 * entera se cambiaba por la de error.
 */
export function bajarPestana<P extends object>(bajar: Bajar<P>): Bajar<P> {
  let llegada: ComponentType<P> | null = null;
  const pedir = async () => {
    llegada = await bajar();
    return llegada;
  };

  function NoLlego(props: P) {
    const [Pestana, setPestana] = useState(() => llegada);
    const [bajando, setBajando] = useState(false);

    async function reintentar() {
      setBajando(true);
      // Si vuelve a fallar, el aviso sigue ahí.
      const pieza = await pedir().catch(() => null);
      setPestana(() => pieza);
      setBajando(false);
    }

    if (Pestana) return <Pestana {...props} />;
    if (bajando) return <SkeletonRejilla etiqueta="Cargando publicaciones" />;
    return (
      <div role="alert" className="px-4 py-6 text-sm text-fg">
        <p>No pudimos abrir esta pestaña. Revisa tu conexión e intenta de nuevo.</p>
        <button type="button" className="mt-2 min-h-11 underline underline-offset-4" onClick={reintentar}>Reintentar</button>
      </div>
    );
  }

  return () => pedir().catch((error: unknown) => {
    reportarError(error, { tags: { action: "inicio", step: "codigo_de_pestana" }, level: "warning" });
    return NoLlego;
  });
}
