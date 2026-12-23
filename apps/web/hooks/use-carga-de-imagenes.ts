"use client";

import { useRef, useState } from "react";

export type EstadoDeImagen = "cargando" | "vista" | "fallida";

interface Intento {
  readonly estado: EstadoDeImagen;
  /** Sube con cada «Reintentar» y va en la clave de la <img>, que así se monta de nuevo. */
  readonly numero: number;
  /** Entre soltar una petición y volver a hacerla no se pinta la <img>. */
  readonly enPausa: boolean;
}

const PRIMERO: Intento = { estado: "cargando", numero: 0, enPausa: false };

/**
 * Las <img> con la misma dirección comparten la petición, aunque se haya quedado colgada. El
 * navegador la suelta un instante después de que ya no la use ninguna: sin este hueco, la
 * nueva recibiría la misma.
 */
const PAUSA_MS = 100;

/**
 * Qué pasó con cada imagen, según su dirección. Va aparte del visor para que otros sepan si
 * ya se vio. La miniatura y la imagen grande cuentan como una: manda lo último que pasó.
 */
export function useCargaDeImagenes() {
  const [intentos, setIntentos] = useState<ReadonlyMap<string, Intento>>(() => new Map<string, Intento>());
  /**
   * Las <img> que se montaron sin haber terminado. La del visor sigue aquí aunque se cierre:
   * fuera de la página también carga, y retiene la petición.
   */
  const sinTerminar = useRef(new Set<HTMLImageElement>());
  const de = (url: string): Intento => intentos.get(url) ?? PRIMERO;

  const marcar = (url: string, estado: EstadoDeImagen) =>
    setIntentos((previos) => {
      const actual = previos.get(url) ?? PRIMERO;
      // La miniatura y la grande avisan cada una: si no cambia nada, no se pinta otra vez.
      return actual.estado === estado ? previos : new Map(previos).set(url, { ...actual, estado });
    });

  return {
    estadoDe: (url: string): EstadoDeImagen => de(url).estado,
    enPausa: (url: string): boolean => de(url).enPausa,
    clave: (url: string): string => `${url}#${de(url).numero}`,

    /** Lo que lleva la <img> de esa dirección para que se sepa si se vio. */
    imagen: (url: string) => ({
      src: url,
      onLoad: () => marcar(url, "vista"),
      onError: () => marcar(url, "fallida"),
      /**
       * Las imágenes también se pintan en el servidor: el navegador puede terminar o romper
       * la carga antes de que React enganche los avisos de arriba, y entonces no llegan. Al
       * montar se le pregunta a la <img> si ya acabó, y si acabó con algo que enseñar. En
       * cuanto se sabe, mandan los avisos: esto corre en cada pintada.
       *
       * Se mira también `currentSrc`: una imagen diferida por `loading="lazy"` todavía no ha
       * pedido nada, y no está ni vista ni fallida.
       */
      ref: (elemento: HTMLImageElement | null) => {
        if (!elemento) return;
        if (!elemento.complete || elemento.currentSrc === "") sinTerminar.current.add(elemento);
        else if (de(url).estado === "cargando") marcar(url, elemento.naturalWidth > 0 ? "vista" : "fallida");
      },
    }),

    /**
     * Las vuelve a pedir, también si seguían cargando. A la dirección no se le añade nada: la
     * firma viaja en ella y tocarla es pedir un 400.
     */
    reintentar: (urls: readonly string[]) => {
      const cambiar = (cambio: (intento: Intento) => Intento) =>
        setIntentos((previos) => new Map([...previos, ...urls.map((url) => [url, cambio(previos.get(url) ?? PRIMERO)] as const)]));

      for (const imagen of sinTerminar.current) {
        if (!urls.includes(imagen.getAttribute("src") ?? "")) continue;
        imagen.removeAttribute("src");
        sinTerminar.current.delete(imagen);
      }
      cambiar(({ numero }) => ({ estado: "cargando", numero: numero + 1, enPausa: true }));
      setTimeout(() => cambiar((intento) => ({ ...intento, enPausa: false })), PAUSA_MS);
    },
  };
}

export type CargaDeImagenes = ReturnType<typeof useCargaDeImagenes>;
