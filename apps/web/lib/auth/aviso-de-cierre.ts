/**
 * Para que la pantalla de entrar diga que la sesión se cerró cuando nadie la cerró en este aparato: se salió desde otro
 * teléfono, o Auth dejó de aceptarla. A quien salió aquí mismo no se le explica.
 *
 * Es una cookie con dos valores fijos, y el texto lo pone la pantalla: ningún enlace la puede poner ni decir otra cosa.
 * Dura un rato porque la respuesta que borra la sesión puede ser la de una precarga, o la del inicio, que se ve sin
 * cuenta: al llegar a entrar ya no queda rastro de que la había.
 *
 * La ponen el proxy y el cliente, así que este archivo no importa nada de ninguno.
 */
export const COOKIE_CIERRE = "vicino_cierre";

/** Lo que lee quien estaba en una pantalla cuando se cerró, junto a un botón «Entrar». */
export const SESION_CERRADA = "Tu sesión se cerró. Entra otra vez para continuar.";

interface Cierre {
  valor: string;
  segundos: number;
}
const POR_FUERA: Cierre = { valor: "fuera", segundos: 600 };
/** Alcanza para que las demás pestañas, que se enteran un poco después, no lo tomen por un cierre de fuera. */
const AQUI: Cierre = { valor: "aqui", segundos: 120 };

/** Lo que el proxy deja puesto cuando Auth contesta que no hay sesión: nada, si la petición no la traía o si se salió aquí. */
export function cierreQueRecordar(traiaSesion: boolean, recuerdo: string | undefined): Cierre | null {
  return traiaSesion && recuerdo !== AQUI.valor ? POR_FUERA : null;
}

/** Si la pantalla de entrar lo explica. */
export function seCerroPorFuera(recuerdo: string | undefined): boolean {
  return recuerdo === POR_FUERA.valor;
}

function poner({ valor, segundos }: Cierre): void {
  const seguro = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE_CIERRE}=${valor}; Max-Age=${segundos}; Path=/; SameSite=Lax${seguro}`;
}

/** Quien estaba en una pantalla se quedó sin sesión. */
export function recordarCierrePorFuera(): void {
  try {
    if (!document.cookie.includes(`${COOKIE_CIERRE}=${AQUI.valor}`)) poner(POR_FUERA);
  } catch {
    // Con las cookies bloqueadas no había sesión que cerrar.
  }
}

/** Va antes de cerrar y no después: lo que ya iba en camino y las demás pestañas se topan con la sesión cerrada. */
export function recordarQueSalioAqui(): void {
  try {
    poner(AQUI);
  } catch {
    // Igual que arriba.
  }
}
