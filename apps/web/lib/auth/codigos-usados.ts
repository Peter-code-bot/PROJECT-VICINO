/**
 * Los `code` de Auth que la app ya intento canjear.
 *
 * Un codigo sirve una vez y ninguno vuelve por tocar de nuevo el mismo correo
 * (Auth contesta que el enlace vencio). Si vuelve es que Android recreo la app
 * que habia cerrado y entrego otra vez el enlace que la creo. Canjearlo de nuevo
 * siempre falla, y ademas borra el verificador PKCE guardado: el correo que la
 * persona acabara de pedir ya no se podia abrir.
 *
 * Va en localStorage, que sobrevive al cierre de la app.
 */
const CLAVE = "vicino:codigos-de-auth-usados";
const SE_RECUERDAN = 10;

function leer(): readonly unknown[] {
  try {
    const guardados: unknown = JSON.parse(window.localStorage.getItem(CLAVE) ?? "[]");
    return Array.isArray(guardados) ? guardados : [];
  } catch {
    return [];
  }
}

export function codigoYaUsado(code: string): boolean {
  return leer().includes(code);
}

export function anotarCodigoUsado(code: string): void {
  try {
    window.localStorage.setItem(CLAVE, JSON.stringify([...leer(), code].slice(-SE_RECUERDAN)));
  } catch {
    // Sin almacenamiento: como antes, se vuelve a intentar y se explica.
  }
}
