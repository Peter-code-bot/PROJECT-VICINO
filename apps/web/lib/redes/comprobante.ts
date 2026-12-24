/**
 * El comprobante con el que se regresa de Meta a «Mis redes». Viaja en el fragmento
 * (`#conexion=…`), que el navegador no manda a ningún servidor. Aquí se lee, se saca de
 * la barra y pasa a la memoria de la pantalla: no se guarda en ningún otro lado.
 */

/** A dónde vuelve la app desde el navegador del teléfono. */
export const REGRESO_A_LA_APP = "vicino://app/vender/redes";

/** Null: esa dirección no trae comprobante. */
function comprobanteDe(direccion: string): string | null {
  const [, fragmento = ""] = direccion.split("#", 2);
  return new URLSearchParams(fragmento).get("conexion");
}

/** La misma dirección sin el comprobante, para quien la guarda. */
export const sinComprobante = (direccion: string): string =>
  comprobanteDe(direccion) === null ? direccion : direccion.split("#", 1)[0]!;

/**
 * Entrega el comprobante con el que cargó la página, y el que llegue con ella abierta:
 * en la app, el enlace de vuelta solo cambia el fragmento. Devuelve cómo dejar de
 * escuchar.
 */
export function escucharComprobantes(alLlegar: (comprobante: string) => void): () => void {
  const recibir = (direccion: string) => {
    const comprobante = comprobanteDe(direccion);
    if (comprobante === null) return;
    // Con null, Next se entera y no lo vuelve a escribir en su siguiente cambio.
    history.replaceState(null, "", location.pathname + location.search);
    if (comprobante) alLlegar(comprobante);
  };
  // En el turno siguiente: Next empieza a mirar la barra después de montar esta pantalla.
  const alCargar = setTimeout(() => recibir(location.href), 0);
  // Del aviso y no de la barra: Next pudo escribirla en medio.
  const alCambiar = ({ newURL }: HashChangeEvent) => recibir(newURL);
  window.addEventListener("hashchange", alCambiar);
  return () => {
    clearTimeout(alCargar);
    window.removeEventListener("hashchange", alCambiar);
  };
}
