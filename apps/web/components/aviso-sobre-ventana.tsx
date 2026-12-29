"use client";

import { useEffect } from "react";

const VENTANA = '[data-modal-open="true"]';

/**
 * Con una ventana abierta, el aviso de error puede tapar el botón que hay que volver a tocar. En cuanto se toca un control
 * en ella, app/globals.css deja que ese aviso suelte los toques, y aquí solo pasan los que van a un control que ya se había
 * tocado: quien toca el aviso encima de «Cancelar» o del fondo no quiso cerrar la ventana ni perder lo escrito.
 */
export function AvisoSobreVentana(): null {
  useEffect(() => {
    const tocados = new WeakMap<Element, Set<string>>();
    const alTocar = (toque: MouseEvent) => {
      if (!(toque.target instanceof Element) || toque.target.closest("[data-sonner-toast]")) return;
      const ventana = toque.target.closest<HTMLElement>(VENTANA) ?? document.querySelector<HTMLElement>(VENTANA);
      if (!ventana) return;
      const control = toque.target.closest("button, a, label");
      // Por su nombre y no por el elemento: hay filas que se quitan al tocarlas y se vuelven a poner si falló.
      const nombre = control?.getAttribute("aria-label") ?? control?.textContent ?? "";
      const nombres = tocados.get(ventana) ?? new Set<string>();
      if (!nombres.has(nombre) && caeEnUnAviso(toque)) {
        toque.preventDefault();
        toque.stopImmediatePropagation();
      } else if (nombre) {
        tocados.set(ventana, new Set([...nombres, nombre]));
        ventana.dataset.tocada = "true";
      }
    };
    // En la captura de window: el toque que no cuenta tampoco lo ven las métricas ni quien pregunta antes de salir.
    window.addEventListener("click", alTocar, true);
    return () => window.removeEventListener("click", alTocar, true);
  }, []);
  return null;
}

/** El toque cayó donde se ve un aviso que deja pasar los toques, y lo recibió lo que está debajo. */
function caeEnUnAviso({ detail, clientX, clientY }: MouseEvent): boolean {
  // El teclado y los lectores de pantalla no tocan el aviso (detail 0). Un diálogo de Radix apaga los toques del body, y
  // ahí el aviso ya los dejaba pasar todos: sigue igual.
  if (detail === 0 || document.body.style.pointerEvents === "none") return false;
  return Array.from(document.querySelectorAll('[data-sonner-toast][data-visible="true"]')).some((aviso) => {
    const { left, right, top, bottom } = aviso.getBoundingClientRect();
    const encima = clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
    return encima && getComputedStyle(aviso).pointerEvents === "none";
  });
}
