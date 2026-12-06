/**
 * Revocar la sesion guardada de una cuenta: Quitar (Configuracion) y Salir de
 * todas (hooks/use-logout.ts). Una sola copia para los dos.
 *
 * Con el candado de la cuenta (candado.ts), el mismo que el llavero y el
 * cambio, y con su entrada releida DENTRO: si el llavero u otra pestaña la
 * rotaron mientras se esperaba, se revocan los tokens que valen ahora, no los
 * que traia quien llama. Si ya no esta, se revoca con la cuenta que trajo.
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
import type { Candado } from "./candado";
import type { ResultadoRevocar, Tokens } from "./sesion-aislada";

export interface PuertoRevocarGuardada {
  /** El candado de cada cuenta (candado.ts). */
  candado: Candado;
  buscar(userId: string): Cuenta | null;
  /** revocarSesion (sesion-aislada.ts): `alRotar` recibe la sesion si el refresh token roto. */
  revocar(tokens: Tokens, alRotar: (sesion: Session) => void): Promise<ResultadoRevocar>;
  actualizarTokens(userId: string, tokens: Tokens): boolean;
  guardar(datos: DatosCuenta): ResultadoGuardar;
}

export function revocarConCandado(cuenta: Cuenta, puerto: PuertoRevocarGuardada): Promise<ResultadoRevocar> {
  const alRotar = (sesion: Session): void => {
    const tokens = { accessToken: sesion.access_token, refreshToken: sesion.refresh_token };
    if (!puerto.actualizarTokens(cuenta.userId, tokens)) puerto.guardar({ ...cuenta, ...tokens });
  };
  return puerto.candado(cuenta.userId, () => puerto.revocar(puerto.buscar(cuenta.userId) ?? cuenta, alRotar));
}
