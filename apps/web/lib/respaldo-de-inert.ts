/**
 * `inert` es lo que impide cambiar un formulario mientras se guarda. Esto tapa lo que deja pasar en Safari; quien lo
 * ponga, importa este archivo.
 *
 * El 15.4, que la app admite, no lo conoce (ni Firefox 111). Los toques los quita globals.css, en `[inert]`; aquí se
 * detiene el teclado, lo que se dicta en el campo que ya tenía el foco y lo que activa un lector de pantalla. No se
 * desactivan los campos: uno desactivado suelta el foco y no va en el envío. Lo que se compone (un acento con tecla
 * muerta, chino) no se deja detener: ahí cambia lo que se ve, no lo que ya se mandó.
 *
 * Los de ahora le quitan el foco al campo, pero no el cursor: con un teclado físico se seguía escribiendo ahí, y
 * «borrar» lo vaciaba.
 */
const estaDentro = (nodo: EventTarget | null | undefined): boolean => nodo instanceof Element && nodo.closest("[inert]") !== null;

function detener(evento: Event): void {
  evento.preventDefault();
  evento.stopImmediatePropagation();
}

function alCambiar(evento: Event): void {
  if (estaDentro(evento.target)) detener(evento);
}

/** Solo sin el foco en nada: Chrome deja el cursor en el formulario aunque ya se esté en un botón de fuera. */
const borraDondeQuedo = ({ key, target }: KeyboardEvent): boolean =>
  (key === "Backspace" || key === "Delete") && target === document.body && estaDentro(window.getSelection()?.anchorNode);

function alTeclear(evento: KeyboardEvent): void {
  // Con estas dos se sale.
  if (evento.key === "Tab" || evento.key === "Escape") return;
  if (estaDentro(evento.target) || borraDondeQuedo(evento)) detener(evento);
}

/** Con las flechas del teclado del iPhone, entrar en una lista es abrirla. En los demás campos el foco se queda: soltarlo devolvía Tab al principio. */
function alEntrar({ target }: Event): void {
  if (estaDentro(target) && (target as HTMLElement).matches("select")) (target as HTMLElement).blur();
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", alTeclear, true);
  window.addEventListener("beforeinput", alCambiar, true);
  if (!("inert" in HTMLElement.prototype)) {
    window.addEventListener("click", alCambiar, true);
    window.addEventListener("focusin", alEntrar, true);
  }
}
