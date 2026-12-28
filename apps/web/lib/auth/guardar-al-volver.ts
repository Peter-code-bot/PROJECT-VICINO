const CLAVE = "vicino:guardar-al-volver";
const VIGENCIA_MS = 30 * 60_000;

/** Quien toca el corazón sin sesión se va a entrar: aquí queda qué publicación quería guardar. */
export function anotarGuardado(productId: string): void {
  try {
    sessionStorage.setItem(CLAVE, JSON.stringify({ productId, vence: Date.now() + VIGENCIA_MS }));
  } catch { /* Sin almacenamiento, al volver toca el corazón otra vez. */ }
}

/** true si esta es la publicación que quería guardar. Vale una vez. */
export function tomarGuardado(productId: string): boolean {
  try {
    const anotado = JSON.parse(sessionStorage.getItem(CLAVE) ?? "{}") as { productId?: string; vence?: number };
    if (anotado.productId !== productId) return false;
    sessionStorage.removeItem(CLAVE);
    return Number(anotado.vence) > Date.now();
  } catch { return false; }
}
