import { useEffect, useState } from "react";

/**
 * Publicar en el muro no vuelve a pedir la pagina (ver publicarEnComunidad), y
 * la cabecera es otra pieza de la misma pagina: el muro le avisa por aqui.
 */
const EVENTO = "vicino:muro-de-comunidad";

interface CambioDelMuro {
  communityId: string;
  /** Publicaciones de mas o de menos. */
  cuantas: number;
  /** Cuando se publico la nueva. */
  cuando?: string;
}

export function avisarCambioDelMuro(cambio: CambioDelMuro): void {
  window.dispatchEvent(new CustomEvent(EVENTO, { detail: cambio }));
}

interface CuentaDelMuro {
  id: string;
  publicaciones_count: number;
  ultima_publicacion_at: string | null;
}

/** Cuantas publicaciones y desde cuando: lo que trajo el servidor mas lo que ha pasado en esta pantalla. */
export function useMuroAlDia(detalle: CuentaDelMuro): Pick<CuentaDelMuro, "publicaciones_count" | "ultima_publicacion_at"> {
  // `de`: a que lectura del servidor se le suma. Otra lectura ya trae lo contado.
  const [visto, setVisto] = useState<{ de: CuentaDelMuro; cuantas: number; cuando?: string }>({ de: detalle, cuantas: 0 });

  useEffect(() => {
    const alCambiar = (evento: Event) => {
      const cambio = (evento as CustomEvent<CambioDelMuro>).detail;
      if (cambio.communityId !== detalle.id) return;
      setVisto((antes) => ({
        de: detalle,
        cuantas: (antes.de === detalle ? antes.cuantas : 0) + cambio.cuantas,
        cuando: cambio.cuando ?? (antes.de === detalle ? antes.cuando : undefined),
      }));
    };
    window.addEventListener(EVENTO, alCambiar);
    return () => window.removeEventListener(EVENTO, alCambiar);
  }, [detalle]);

  const { cuantas, cuando } = visto.de === detalle ? visto : { cuantas: 0, cuando: undefined };
  return {
    publicaciones_count: Math.max(0, detalle.publicaciones_count + cuantas),
    ultima_publicacion_at: cuando ?? detalle.ultima_publicacion_at,
  };
}
