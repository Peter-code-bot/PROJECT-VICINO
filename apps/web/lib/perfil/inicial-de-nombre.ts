/**
 * El primer carácter entero de un nombre, para el círculo sin foto.
 *
 * `nombre[0]` y `charAt(0)` parten un emoji por la mitad: el servidor manda
 * «�», el navegador tiene otra cosa, y React pinta la página otra vez (error
 * 418). `Array.from` separa por caracteres enteros.
 */
export function inicialDeNombre(nombre: string | null | undefined, sinNombre = "?"): string {
  const [primero = sinNombre] = Array.from(nombre?.trim() ?? "");
  return primero.toUpperCase();
}
