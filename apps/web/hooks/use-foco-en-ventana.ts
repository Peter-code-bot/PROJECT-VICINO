"use client";

import { useEffect, type RefObject } from "react";
import { abreTeclado } from "@/lib/onboarding/abre-teclado";

const ENFOCABLES =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], video[controls], [tabindex="0"]';

/** Lo que puede quedar encima de una ventana: otra ventana, un dialogo o un menu. */
const CAPAS = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-modal-open="true"]';

/** Para el teclado, un grupo de opciones es una sola parada. */
function mismaParada(uno: Element | null, otro: HTMLElement | undefined): boolean {
  if (uno === otro) return true;
  const [a, b] = [uno, otro] as Array<HTMLInputElement | null | undefined>;
  return a?.type === "radio" && b?.type === "radio" && a.name !== "" && a.name === b.name;
}

/**
 * El foco va a la ventana y no a su primer control: un campo sacaria el teclado, y un boton podria pintar su anillo a
 * quien toca con el dedo. El estilo va aqui porque el :focus-visible de globals.css, que pinta un anillo y cambia las
 * esquinas, le gana a las clases.
 */
function entrarA(panel: HTMLElement): void {
  const esquinas = getComputedStyle(panel).borderRadius;
  panel.tabIndex = -1;
  panel.style.outline = "none";
  panel.focus({ preventScroll: true });
  if (!panel.matches(":focus-visible")) return;
  panel.style.borderRadius = esquinas;
  panel.addEventListener("blur", () => {
    // Al cambiar de aplicacion tambien hay blur, pero el foco sigue aqui.
    if (document.activeElement !== panel) panel.style.borderRadius = "";
  });
}

/**
 * El foco de una ventana propia mientras `abierta` es true: entra al abrir, Tab y Mayus+Tab dan la vuelta dentro y al
 * cerrar regresa a donde estaba. `ventana` es el elemento con role="dialog". Como se cierra no es cosa suya: eso sigue
 * en useCerrarConEscape y en cada ventana.
 *
 * Es lo que ya hacia components/product/bottom-sheet.tsx, que despues del 4-ene-2027 puede usar esta pieza.
 */
export function useFocoEnVentana(abierta: boolean, ventana: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const panel = ventana.current;
    if (!abierta || !panel) return;
    const previo = document.activeElement;
    // Las capas que ya estaban van debajo; si aparece otra, va encima y el Tab es suyo.
    const debajo = new Set(document.querySelectorAll(CAPAS));
    const hayOtraEncima = () => Array.from(document.querySelectorAll(CAPAS)).some((capa) => !debajo.has(capa));

    if (!panel.contains(previo)) entrarA(panel);

    function alTabular(e: KeyboardEvent) {
      if (e.key !== "Tab" || e.defaultPrevented || !panel || hayOtraEncima()) return;
      const paradas = Array.from(panel.querySelectorAll<HTMLElement>(ENFOCABLES)).filter(
        (elemento) => elemento.getClientRects().length > 0,
      );
      const orilla = e.shiftKey ? paradas[0] : paradas.at(-1);
      const vuelta = e.shiftKey ? paradas.at(-1) : paradas[0];
      const entrar = () => (paradas.find((p) => mismaParada(p, vuelta) && (p as HTMLInputElement).checked) ?? vuelta ?? panel).focus();
      const activo = document.activeElement;
      const enLaOrilla =
        paradas.length === 0 || !panel.contains(activo) || (e.shiftKey && activo === panel) || mismaParada(activo, orilla);
      // Un video tiene varios controles y todos dicen ser el video: cual es el ultimo solo lo sabe el navegador.
      if (enLaOrilla && activo?.localName !== "video") {
        e.preventDefault();
        entrar();
        return;
      }
      // Lo decide el navegador. Si con eso el foco salio de la ventana, vuelve a entrar.
      setTimeout(() => {
        if (panel.isConnected && !panel.contains(document.activeElement) && !hayOtraEncima()) entrar();
      });
    }
    // En captura: antes que el Tab de un dialogo de Radix que tenga dentro a esta ventana.
    document.addEventListener("keydown", alTabular, true);

    return () => {
      document.removeEventListener("keydown", alTabular, true);
      const activo = document.activeElement;
      const loTieneOtro = activo !== null && activo !== document.body && !panel.contains(activo);
      if (loTieneOtro || !(previo instanceof HTMLElement) || !previo.isConnected) return;
      // Volver a un campo de texto sacaria el teclado a quien toca con el dedo.
      if (abreTeclado(previo) && matchMedia("(pointer: coarse)").matches) return;
      previo.focus({ preventScroll: true });
    };
  }, [abierta, ventana]);
}
