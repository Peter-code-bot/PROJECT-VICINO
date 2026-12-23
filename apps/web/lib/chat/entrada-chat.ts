/**
 * `/chat?seller=…` abre una conversación y, con intención de compra, avisa al
 * vendedor. Quien toca un botón de la app espera eso mismo, así que entra
 * directo. A quien llega por un enlace se le pregunta antes (ChatEntry).
 *
 * Los botones se arman con `enlaceAlChat`, que anota el toque; ChatEntry lo
 * recoge con `tomarToque`. Vale una sola vez y para esa misma conversación.
 */

const ALMACEN = "vicino:toque-chat";
const VIGENCIA_MS = 5 * 60_000;

/** Solo si el navegador bloquea localStorage: alcanza para la misma pestaña. */
let enMemoria: string | null = null;

const conversacion = (vendedorId: string, productoId?: string, clave?: string): string =>
  [vendedorId, productoId ?? "", clave ?? ""].join("|");

function anotarToque(destino: string): void {
  const toque = `${destino}|${Date.now() + VIGENCIA_MS}`;
  try {
    // localStorage y no sessionStorage: el clic central abre otra pestaña.
    localStorage.setItem(ALMACEN, toque);
  } catch {
    enMemoria = toque;
  }
}

function leerToque(): string | null {
  try {
    return localStorage.getItem(ALMACEN) ?? enMemoria;
  } catch {
    return enMemoria;
  }
}

function borrarToque(): void {
  enMemoria = null;
  try {
    localStorage.removeItem(ALMACEN);
  } catch {
    // Con el almacén bloqueado solo existía la copia en memoria.
  }
}

interface DestinoDeChat {
  vendedorId: string;
  productoId?: string;
  /** La clave de la ficha. Con ella el enlace es de compra; sin ella, solo para escribir. */
  claveCompra?: string;
}

interface EnlaceAlChat {
  href: string;
  prefetch: false;
  onClick: () => void;
  onAuxClick: (evento: { button: number }) => void;
}

/** Props del enlace con el que un botón de la app abre una conversación. */
export function enlaceAlChat({ vendedorId, productoId, claveCompra }: DestinoDeChat): EnlaceAlChat {
  const producto = productoId ? `&product=${productoId}` : "";
  const compra = claveCompra ? `&intent=buy&k=${claveCompra}` : "";
  const anotar = () => anotarToque(conversacion(vendedorId, productoId, claveCompra));
  return {
    href: `/chat?seller=${vendedorId}${producto}${compra}`,
    prefetch: false,
    onClick: anotar,
    onAuxClick: ({ button }) => { if (button === 1) anotar(); },
  };
}

/** El enlace de compra también sirve para un servicio, pero unas clases o un cuarto en renta no «se compran». */
export function textoDeCompra(tipo?: string | null): string {
  return tipo === "servicio" ? "Me interesa" : "Quiero comprarlo";
}

/** true si esta entrada viene de un botón de la app. Gasta el toque. */
export function tomarToque({ sellerId, productId, clave }: { sellerId: string; productId?: string; clave?: string }): boolean {
  const toque = leerToque();
  if (!toque) return false;
  const corte = toque.lastIndexOf("|");
  const vigente = Number(toque.slice(corte + 1)) > Date.now();
  // El de otra conversación se deja: puede ser de una pestaña que aún carga.
  if (vigente && toque.slice(0, corte) !== conversacion(sellerId, productId, clave)) return false;
  borrarToque();
  return vigente;
}
