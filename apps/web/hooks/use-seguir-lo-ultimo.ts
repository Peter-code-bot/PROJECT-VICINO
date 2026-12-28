"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

/** Con menos de esto por bajar (px), la lista cuenta como abajo del todo. */
const CERCA = 24;
/** A quien subio menos de esto (px), un mensaje nuevo todavia lo baja a verlo: mas arriba, esta leyendo. */
const CERCA_DEL_FINAL = 120;

export const enLoUltimo = ({ scrollHeight, scrollTop, clientHeight }: HTMLElement) => scrollHeight - scrollTop - clientHeight < CERCA;

/** Pone la lista en su meta. A donde se quedo la vez pasada solo llega cuando ya cargo lo suficiente para que quepa. */
function acomodar(lista: HTMLElement | null, metaRef: RefObject<number | null>, alturaRef: RefObject<number>) {
  if (!lista || metaRef.current === null) return;
  lista.scrollTop = Math.min(metaRef.current, lista.scrollHeight);
  // El navegador avisa despues. Sin anotarlo ya, no se nota que alguien subio de un salto: con Inicio, con la barra
  // o con el lector de pantalla.
  alturaRef.current = lista.scrollTop;
  // Con holgura: el navegador puede redondear lo que se le pide.
  if (lista.scrollTop > metaRef.current - 1) metaRef.current = null;
}

/**
 * A donde va la lista del chat cuando cambia de tamano. Se abre en lo ultimo y ahi sigue mientras cargan las
 * tarjetas de venta y de pago, o si el teclado le quita alto. En cuanto la persona sube a leer, o toca algo de una
 * tarjeta, ya nada se mueve solo: lo que abre ese toque se despliega donde esta. Vuelve a seguir al regresar abajo.
 */
export function useSeguirLoUltimo({ listaRef, contenidoRef, mensajes, dondeSeQuedo }: {
  listaRef: RefObject<HTMLElement | null>;
  /** Los mensajes, sin los avisos de conexion, que van y vienen. */
  contenidoRef: RefObject<HTMLElement | null>;
  mensajes: number;
  /** La altura a la que se dejo al ir a la publicacion, si se viene de ahi. */
  dondeSeQuedo: () => number | undefined;
}) {
  const [alEntrar] = useState(dondeSeQuedo);
  /** El final (Infinity), donde se quedo la vez pasada (solo mientras no quepa) o ninguna. */
  const metaRef = useRef<number | null>(alEntrar ?? Infinity);
  /** Subio a leer, o volvio a donde iba: hasta que regrese abajo. Tocar algo de una tarjeta no cuenta. */
  const leyendoRef = useRef(alEntrar !== undefined);
  const alturaRef = useRef(0);
  const mensajesRef = useRef(mensajes);

  useLayoutEffect(() => { mensajesRef.current = mensajes; }, [mensajes]);
  // Antes de pintar, y antes de que se mire si toca traer mensajes anteriores.
  useLayoutEffect(() => acomodar(listaRef.current, metaRef, alturaRef), [listaRef]);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    let medidos = mensajesRef.current;
    const observador = new ResizeObserver(() => {
      const hayNuevo = mensajesRef.current > medidos;
      medidos = mensajesRef.current;
      // Un mensaje nuevo baja con su propia animacion: moverla de golpe la cortaria.
      if (!hayNuevo) acomodar(listaRef.current, metaRef, alturaRef);
    });
    if (listaRef.current) observador.observe(listaRef.current);
    if (contenidoRef.current) observador.observe(contenidoRef.current);
    return () => observador.disconnect();
  }, [listaRef, contenidoRef]);

  const alMover = useCallback(() => {
    const lista = listaRef.current;
    if (!lista) return;
    const subio = lista.scrollTop < alturaRef.current;
    alturaRef.current = lista.scrollTop;
    if (enLoUltimo(lista)) { metaRef.current ??= Infinity; leyendoRef.current = false; }
    else if (subio) { metaRef.current = null; leyendoRef.current = true; }
  }, [listaRef]);
  const alTocar = useCallback((toque: MouseEvent) => {
    if ((toque.target as Element).closest("button, a, input, select, textarea, label, summary")) metaRef.current = null;
  }, []);
  const sigue = useCallback(() => metaRef.current === Infinity, []);
  /** Se baja a ver un mensaje: lo que cargue detras de el tambien se ve. */
  const seguir = useCallback(() => { metaRef.current = Infinity; }, []);
  /** Justo antes de poner un mensaje que llega: despues, la lista ya crecio y no se sabe donde se estaba. */
  const seguirSiNoLee = useCallback(() => {
    const lista = listaRef.current;
    if (!lista) return;
    if (!leyendoRef.current || lista.scrollHeight - lista.scrollTop - lista.clientHeight < CERCA_DEL_FINAL) metaRef.current = Infinity;
  }, [listaRef]);
  /** Lo que llego mientras no se miraba queda debajo de donde se iba leyendo. Falso si cupo: ya se ve. */
  const quedarse = useCallback((): boolean => {
    if (!listaRef.current || enLoUltimo(listaRef.current)) return false;
    metaRef.current = null;
    leyendoRef.current = true;
    return true;
  }, [listaRef]);
  return { alMover, alTocar, sigue, seguir, seguirSiNoLee, quedarse };
}
