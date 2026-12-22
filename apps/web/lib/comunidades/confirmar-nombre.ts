/**
 * Confirmacion de "Eliminar comunidad": quien administra escribe el nombre de
 * la comunidad y el boton solo se activa cuando coincide.
 *
 * El nombre se compara sin mayusculas, sin tildes y sin espacios de mas. La
 * confirmacion existe para frenar un toque accidental, no para hacer un examen
 * de ortografia: en el celular el teclado pone mayuscula al inicio y quita o
 * agrega tildes solo, y un "Mercado San Jose" contra "Mercado San José" que no
 * deja eliminar solo frustra. Lo que si exige es escribir el nombre completo:
 * un prefijo o un nombre vacio no cuentan.
 */
export function normalizarNombreConfirmacion(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es-MX")
    .replace(/\s+/g, " ")
    .trim();
}

export function nombreConfirmado(escrito: string, nombre: string): boolean {
  const esperado = normalizarNombreConfirmacion(nombre);
  if (!esperado) return false;
  return normalizarNombreConfirmacion(escrito) === esperado;
}
