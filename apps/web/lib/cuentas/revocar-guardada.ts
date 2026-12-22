/**
 * Revocar la sesion guardada de una cuenta: Quitar (Configuracion) y Salir de
 * todas (hooks/use-logout.ts). Una sola copia para los dos.
 *
 * Con el candado de la cuenta (candado.ts), el mismo que el llavero y el
 * cambio, y con su entrada releida DENTRO: si el llavero u otra pestaña la
 * rotaron mientras se esperaba, se revocan los tokens que valen ahora, no los
 * que traia quien llama. Si ya no esta, se revoca con la cuenta que trajo.
 *
 * Revocada, la cuenta sale de la boveda tambien DENTRO del candado. Si saliera
 * despues de soltarlo, el llavero de otra pestaña podia tomarlo en medio,
 * refrescar con los tokens ya revocados y avisar «La sesion de X vencio» de
 * una cuenta que la persona estaba quitando a proposito. Con ella se van sus
 * pistas de chat de esta pestaña (lib/chat/pista-de-cuenta.ts).
 *
 * La espera para conseguir el candado tiene tope (TOPE_ESPERA_CANDADO_MS):
 * agotada, no se revoca nada y vuelve como un fallo de red, que Quitar y Salir
 * de todas ya saben contestar («revisa tu conexion e intentalo de nuevo»).
 *
 * Si cargar la sesion rota el refresh token (alRotar), se guardan los tokens
 * nuevos aunque el /logout falle despues: son los unicos que valen. Solo los
 * tokens, sin subir `ultimoUso`: una cuenta cuya revocacion fallo por red no
 * debe pasar a ser "la mas reciente". Si la entrada ya no esta, se vuelve a
 * guardar la cuenta con ellos, para no olvidar una sesion aun valida.
 *
 * Con puertos para probarlo con node:test; puertos.ts lo conecta con la boveda,
 * navigator.locks y el cliente aislado (revocarCuentaGuardada).
 */
import type { Session } from "@supabase/supabase-js";
import type { Cuenta, DatosCuenta, ResultadoGuardar } from "./boveda";
import { EsperaDeCandadoAgotada, type Candado } from "./candado";
import { TOPE_ESPERA_CANDADO_MS, type ResultadoRevocar, type Tokens } from "./sesion-aislada";

/** Lo de revocarSesion. `sigueGuardada`: se revoco, pero no se pudo escribir en la boveda y la cuenta sigue en la lista. */
export type ResultadoRevocarGuardada = ResultadoRevocar & { sigueGuardada?: true };

export interface PuertoRevocarGuardada {
  /** El candado de cada cuenta (candado.ts). */
  candado: Candado;
  buscar(userId: string): Cuenta | null;
  /** revocarSesion (sesion-aislada.ts): `alRotar` recibe la sesion si el refresh token roto. */
  revocar(tokens: Tokens, alRotar: (sesion: Session) => void): Promise<ResultadoRevocar>;
  actualizarTokens(userId: string, tokens: Tokens): boolean;
  guardar(datos: DatosCuenta): ResultadoGuardar;
  /** Saca la cuenta de la boveda (quitarCuenta). Solo dentro del candado y solo si la revocacion salio bien. */
  quitar(userId: string): boolean;
  /** Borra sus pistas de chat de esta pestaña (borrarPistasDeCuenta). Tambien solo si la revocacion salio bien. */
  olvidarPistas(userId: string): void;
}

export async function revocarConCandado(cuenta: Cuenta, puerto: PuertoRevocarGuardada): Promise<ResultadoRevocarGuardada> {
  const alRotar = (sesion: Session): void => {
    const tokens = { accessToken: sesion.access_token, refreshToken: sesion.refresh_token };
    if (!puerto.actualizarTokens(cuenta.userId, tokens)) puerto.guardar({ ...cuenta, ...tokens });
  };
  const revocarYQuitar = async (): Promise<ResultadoRevocarGuardada> => {
    const resultado = await puerto.revocar(puerto.buscar(cuenta.userId) ?? cuenta, alRotar);
    // Con un fallo de red la entrada se queda (con los tokens rotados, si los
    // hubo) para reintentar, y sus pistas de chat tambien.
    if (resultado.ok) {
      const quitada = puerto.quitar(cuenta.userId);
      // La cuenta ya salio del telefono: su id tampoco se queda en las pistas de esta pestaña.
      puerto.olvidarPistas(cuenta.userId);
      if (!quitada) return { ...resultado, sigueGuardada: true };
    }
    return resultado;
  };
  try {
    return await puerto.candado(cuenta.userId, revocarYQuitar, { esperaMaxMs: TOPE_ESPERA_CANDADO_MS });
  } catch (error) {
    // Nada corrio: la entrada sigue en la boveda y se puede reintentar.
    if (error instanceof EsperaDeCandadoAgotada) return { ok: false, clase: "red", error };
    throw error;
  }
}
