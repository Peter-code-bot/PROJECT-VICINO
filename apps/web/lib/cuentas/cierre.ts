/**
 * Cierre de sesion consciente de cuentas (decision D3), con puertos para
 * poder probarlo. hooks/use-logout.ts solo pone los cables y navega.
 *
 * Lo que se cumple siempre: despues de «Cerrar sesion», esa cuenta no queda
 * en la boveda, que es de donde /login saca «Continuar como», sin contraseña.
 * Si la sesion sigue viva, su espejo (RegistroCuentaActiva) la repone solo.
 *
 *   1. Se va la cuenta que enseña la pantalla, y sale de la boveda al tocar el
 *      boton, antes de hablar con Auth. La cookie solo dice como cerrarla, y
 *      puede no estar: la borra el proxy cuando Auth no la puede renovar, y
 *      auth-js dentro de getSession() o de signOut(), con un 429 o un 500.
 *   2. Con `todas`: revocar cada dormida con el cliente aislado ANTES de tocar
 *      nada de la activa (ni su token de push). Cada una sale de la boveda al
 *      revocarse, dentro de su candado (revocar-guardada.ts), no aqui. Si
 *      alguna falla por red, se para AQUI y se avisa: "salir de todas" promete
 *      un telefono limpio, y borrar de la boveda una sesion que sigue viva en
 *      el servidor (indefinidamente: no caducan) seria mentir. Las que si se
 *      revocaron ya salieron de la boveda; reintentar es seguro, y la activa
 *      sigue intacta, con su push.
 *   3. Soltar el token de push de la que se va (mejor esfuerzo; el token es
 *      del telefono).
 *   4. Marcar el cambio en curso ANTES de signOut: el SIGNED_OUT que emite
 *      llegaria a session-data-provider y sin marca haria la navegacion dura
 *      a /login, antes de pasar a la siguiente o con el paso 6 a medias.
 *   5. signOut() GLOBAL, igual que siempre: revoca la activa en todos los
 *      dispositivos. Si falla y la cookie sigue ahi, no se navega (la sesion
 *      sigue viva) y se vuelve a pedir el registro de push que el paso 3 solto.
 *   6. Sin cookie, signOut() contesta bien sin haber revocado nada: se cierra,
 *      tambien GLOBAL, con la copia que habia en la boveda. Si no se puede, se
 *      sale igual y se avisa. Con `todas`, la boveda se vacia.
 *   7. Si hay siguiente, se renueva la marca y se despierta con aplicarCuenta.
 *      Si eso falla, se avisa y se va a /login: ya no hay sesion.
 */
import type { AuthError } from "@supabase/supabase-js";
import type { Cuenta } from "./boveda";
import { nombreVisible, type ResultadoCambio } from "./cambio";
import type { ResultadoRevocar } from "./sesion-aislada";

export interface PuertoCierre {
  /** El userId de la cookie, sin red. null si no hay sesion. */
  sesionActual(): Promise<string | null>;
  /** Si la cookie de sesion sigue en el navegador, sin red: tras un fallo de Auth, dice si auth-js la borro. */
  hayCookie(): boolean;
  soltarTokenPush(userId: string): Promise<void>;
  /** Vuelve a pedir el registro de push (lib/push/registro.ts) si el cierre no prospero. */
  pedirRegistroPush(): void;
  /**
   * Revoca una dormida y, si sale bien, la saca de la boveda dentro de su
   * candado (revocarCuentaGuardada). Quien lo implementa persiste los tokens
   * rotados (alRotar).
   */
  revocar(cuenta: Cuenta): Promise<ResultadoRevocar>;
  /** Lo que signOut() ya no puede hacer sin cookie: cierra en todos los dispositivos con los tokens de la copia. */
  cerrarCopia(copia: Cuenta): Promise<ResultadoRevocar>;
  signOut(): Promise<{ error: AuthError | null }>;
  aplicar(destino: Cuenta): Promise<ResultadoCambio>;
  boveda: {
    buscar(userId: string): Cuenta | null;
    quitar(userId: string): void;
    vaciar(): void;
    cuentaMasReciente(excluir: string | null): Cuenta | null;
    cuentasDormidas(activa: string | null): Cuenta[];
  };
  marcar(userId: string): void;
  desmarcar(): void;
  /** Para Sentry: el paso y el error. Ni ids, ni tokens, ni correos (regla de 18a). */
  reportar(paso: string, error: unknown, nivel?: "warning" | "error"): void;
  /** Borra de esta pestaña las pistas de chat de una cuenta que salio del telefono (borrarPistasDeCuenta). */
  olvidarPistas(userId: string): void;
}

export interface OpcionesCierre {
  /** La cuenta que enseña la pantalla. Es la que se cierra, aunque la cookie ya no este o sea de otra. */
  cuenta: string;
  /** Revoca tambien las cuentas dormidas y vacia la boveda: el telefono queda limpio. */
  todas?: boolean;
}

export type ResultadoCierre =
  /** Se salio. `siguiente` es la cuenta que quedo activa (`faltaCodigo`: ver ResultadoCambio), o null si hay que ir a /login; el aviso se enseña en los dos casos. */
  | { ok: true; siguiente: { userId: string; nombre: string; faltaCodigo?: true } | null; aviso?: string }
  /** No se cerro nada: la sesion sigue viva y quien llama muestra el mensaje. */
  | { ok: false; mensaje: string };

const NO_SE_CERRO = { ok: false, mensaje: "No se pudo cerrar tu sesión. Revisa tu conexión e inténtalo de nuevo." } as const;
const SIN_CONFIRMAR = "Saliste en este dispositivo, pero no pudimos cerrar tus sesiones en los demás. Para cerrarlas, entra de nuevo y cierra sesión.";

export async function cerrarSesionConCuentas(puerto: PuertoCierre, { cuenta, todas = false }: OpcionesCierre): Promise<ResultadoCierre> {
  let copia: Cuenta | null = null;
  /** La saca de la boveda y se queda con sus tokens: sin cookie, son lo unico con que cerrarla. */
  const sacar = (): void => {
    copia = puerto.boveda.buscar(cuenta) ?? copia;
    puerto.boveda.quitar(cuenta);
  };
  // Con `todas` y sesion se espera: si una dormida falla no se cierra nada, y esta sigue en su sitio.
  if (!todas) sacar();

  let activa: string | null = null;
  try {
    activa = await puerto.sesionActual();
  } catch (excepcion) {
    puerto.reportar("sesion_actual", excepcion, "warning");
    if (puerto.hayCookie()) return NO_SE_CERRO;
  }
  // Otra vez: si al leer la sesion se renovo, su espejo la volvio a guardar.
  if (!todas || !activa) sacar();

  if (todas) {
    const fallidas: Cuenta[] = [];
    for (const dormida of puerto.boveda.cuentasDormidas(cuenta)) {
      // Revocada, ya salio de la boveda dentro de su candado.
      const resultado = await puerto.revocar(dormida);
      if (!resultado.ok) {
        fallidas.push(dormida);
        // Sin el id de la dormida: un evento por cada una ya cuenta cuantas fallaron.
        puerto.reportar("revocar_dormida", resultado.error, "warning");
      }
    }
    if (fallidas.length > 0) {
      if (!puerto.hayCookie()) sacar();
      const nombres = fallidas.map(nombreVisible).join(", ");
      return { ok: false, mensaje: `No se pudo salir de ${nombres}. Revisa tu conexión e inténtalo de nuevo.` };
    }
    sacar();
  }

  // Otra pestaña cambio de cuenta y esta pantalla se quedo atras: la sesion de la cookie no se toca.
  const deOtra = !todas && activa !== null && activa !== cuenta;
  if (activa && !deOtra) {
    try {
      await puerto.soltarTokenPush(activa);
    } catch (excepcion) {
      puerto.reportar("soltar_token_push", excepcion, "warning");
    }
  }

  const siguiente = todas ? null : puerto.boveda.cuentaMasReciente(cuenta);
  // signOut() solo revoca la sesion de la cookie, y sin ella contesta igual de bien.
  let revocada = activa === cuenta && puerto.hayCookie();
  if (siguiente || !revocada) puerto.marcar(siguiente?.userId ?? cuenta);
  if (!deOtra) {
    try {
      const { error } = await puerto.signOut();
      if (error) throw error;
    } catch (excepcion) {
      sacar();
      const sigueViva = puerto.hayCookie();
      puerto.reportar("sign_out", excepcion, sigueViva ? "error" : "warning");
      if (sigueViva) {
        puerto.desmarcar();
        // La sesion sigue viva pero su token de push ya se solto: se vuelve a pedir.
        if (activa) puerto.pedirRegistroPush();
        return NO_SE_CERRO;
      }
      revocada = false;
      if (!siguiente) puerto.marcar(cuenta);
    }
  }
  // Otra vez: si signOut() renovo la sesion antes de cerrarla, su espejo la volvio a guardar.
  sacar();
  // Las de las dormidas ya se fueron al revocarlas (revocar-guardada.ts).
  puerto.olvidarPistas(cuenta);
  if (todas) puerto.boveda.vaciar();

  const aviso = revocada || (await cerrarConLaCopia(puerto, copia)) ? undefined : SIN_CONFIRMAR;
  if (!siguiente) {
    if (!revocada) puerto.desmarcar();
    return { ok: true, siguiente: null, ...(aviso && { aviso }) };
  }

  // La marca se renueva: el /logout pudo tardar y la vigencia cuenta desde que se puso.
  puerto.marcar(siguiente.userId);
  const resultado = await puerto.aplicar(siguiente);
  if (!resultado.ok) {
    puerto.desmarcar();
    if (resultado.motivo === "red") puerto.reportar("cierre_siguiente", new Error(resultado.motivo), "warning");
    return { ok: true, siguiente: null, aviso: aviso ? `${aviso} ${resultado.mensaje}` : resultado.mensaje };
  }
  const { userId, nombre, faltaCodigo } = resultado;
  return { ok: true, siguiente: { userId, nombre, ...(faltaCodigo && { faltaCodigo }) }, ...(aviso && { aviso }) };
}

/** true si Auth confirmo el cierre, o si esa sesion ya no existia. */
async function cerrarConLaCopia(puerto: PuertoCierre, copia: Cuenta | null): Promise<boolean> {
  if (!copia) return false;
  try {
    const resultado = await puerto.cerrarCopia(copia);
    if (resultado.ok) return true;
    puerto.reportar("cerrar_copia", resultado.error, "warning");
  } catch (excepcion) {
    puerto.reportar("cerrar_copia", excepcion, "warning");
  }
  return false;
}
