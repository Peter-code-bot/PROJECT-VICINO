"use client";

import { useCallback, useEffect, useState } from "react";
import { alDia } from "@/lib/comunidades/al-dia";
import { conRelacion } from "@/lib/comunidades/relacion";
import type { ComunidadCercana } from "@/lib/comunidades/tipos";
import { avisoDeRed } from "@/lib/net/fallo-de-red";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import type { EstadoRelacion } from "./join-button";

const buscarComunidades = enSegundoPlano("buscarComunidades");

/** Sin escribir durante este rato, se busca. */
const PAUSA_MS = 350;

/** `de` es la búsqueda que contesta: si ya no es la de la caja, no se pinta. */
type Respuesta = { de: string; items: ComunidadCercana[] } | { de: string; error: string };

interface Busqueda {
  /** null = todavía no contesta. */
  respuesta: Respuesta | null;
  /** La base todavía no sabe buscar. */
  sinBuscador: boolean;
  reintentar: () => void;
  cambiarRelacion: (id: string, estado: EstadoRelacion) => void;
}

/**
 * Busca `texto` cuando se deja de escribir. De una en una: con mala señal, la última competiría con todas las de antes.
 * Mientras una viene, lo que se siga escribiendo espera, y después solo sale lo último.
 */
export function useBuscarComunidades(texto: string | null, lat: number | null, lng: number | null): Busqueda {
  const [respuesta, setRespuesta] = useState<Respuesta | null>(null);
  const [enCamino, setEnCamino] = useState(false);
  const [intento, setIntento] = useState(0);
  const [sinBuscador, setSinBuscador] = useState(false);

  const clave = texto === null ? null : JSON.stringify([texto, lat, lng, intento]);
  const vigente = respuesta !== null && respuesta.de === clave ? respuesta : null;
  const falta = clave !== null && vigente === null && !sinBuscador;

  useEffect(() => {
    if (!falta || enCamino || texto === null || clave === null) return;
    const reloj = setTimeout(() => {
      setEnCamino(true);
      alDia(() => buscarComunidades({ texto, lat, lng }))
        .then(
          (r) => {
            if ("sinBuscador" in r) setSinBuscador(true);
            else setRespuesta("error" in r ? { de: clave, error: r.error } : { de: clave, items: r.data });
          },
          (error: unknown) => {
            const mensaje = avisoDeRed(error) ?? avisoDeCorte(error, "No se pudo buscar. Inténtalo de nuevo.");
            setRespuesta({ de: clave, error: mensaje });
          },
        )
        .finally(() => setEnCamino(false));
    }, PAUSA_MS);
    return () => clearTimeout(reloj);
  }, [falta, enCamino, texto, lat, lng, clave]);

  // Un fallo vale mientras no se toque lo escrito: si después se escribe lo mismo, se intenta otra vez.
  useEffect(() => () => setRespuesta((r) => (r && "error" in r ? null : r)), [clave]);

  // Sin nada que buscar se ve la lista de cerca, y ahí se puede entrar a una. Lo que ya contestó, o venga en camino, no
  // lo sabe: al volver a buscar, aunque sea lo mismo, se pregunta otra vez.
  const buscando = texto !== null;
  useEffect(() => () => { if (buscando) setIntento((n) => n + 1); }, [buscando]);

  const reintentar = useCallback(() => setIntento((n) => n + 1), []);
  const cambiarRelacion = useCallback(
    (id: string, estado: EstadoRelacion) =>
      setRespuesta((r) => (r && "items" in r ? { ...r, items: conRelacion(r.items, id, estado) } : r)),
    [],
  );

  return { respuesta: vigente, sinBuscador, reintentar, cambiarRelacion };
}
