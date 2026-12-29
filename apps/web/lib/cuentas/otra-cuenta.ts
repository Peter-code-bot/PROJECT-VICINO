/** En otra pestaña entró otra cuenta y la persona se quedó en un formulario de la de antes. */
export const OTRA_CUENTA = "Entraste con otra cuenta y no se guardó nada. Regresa a la de antes e inténtalo de nuevo: lo que escribiste sigue aquí.";

/**
 * Si el formulario lo abrió otra cuenta, según su «expectedUserId». Una pestaña abierta con la
 * versión anterior no lo manda, y pasa como siempre.
 */
export function esDeOtraCuenta(formData: FormData, userId: string): boolean {
  const deQuien = formData.get("expectedUserId");
  return deQuien !== null && deQuien !== userId;
}
