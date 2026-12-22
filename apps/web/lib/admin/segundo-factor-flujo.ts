/**
 * Los pasos del segundo factor contra Supabase Auth: leer el estado, preparar
 * la inscripción y verificar un código. La API de MFA se inyecta (en la
 * pantalla es `supabase.auth.mfa` del cliente del navegador) para poder
 * probar el orden de las llamadas sin red (segundo-factor-flujo.test.ts).
 *
 * El código lo valida Supabase; aquí solo se decide qué pedirle y cuándo.
 * Ninguna función devuelve ni registra el error original: solo un `Fallo`
 * (lib/admin/segundo-factor.ts), sin su mensaje.
 */
import { conTope, TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import {
  claveNormalizada,
  codigoCompleto,
  decidirPantalla,
  enlaceOtpauth,
  falloDeError,
  falloDeFormato,
  nombreDeFactor,
  qrComoDataUrl,
  type Etapa,
  type FactorMfa,
  type Fallo,
  type Pantalla,
} from "./segundo-factor";

/** Respuesta de supabase-js: `data` o `error`. */
interface Respuesta<T> {
  data: T | null;
  error: unknown;
}

/** Lo que esta pantalla usa de `supabase.auth.mfa` (supabase-js v2). */
export interface ApiMfa {
  getAuthenticatorAssuranceLevel(): Promise<Respuesta<{ currentLevel: string | null }>>;
  /** `all` trae también los factores sin verificar; `totp` solo los verificados. */
  listFactors(): Promise<Respuesta<{ all: FactorMfa[] }>>;
  unenroll(parametros: { factorId: string }): Promise<Respuesta<unknown>>;
  enroll(parametros: {
    factorType: "totp";
    friendlyName: string;
  }): Promise<Respuesta<{ id: string; totp: { qr_code: string; secret: string; uri: string } }>>;
  /** Crea el reto y lo verifica; si sale bien, supabase-js guarda la sesión aal2. */
  challengeAndVerify(parametros: { factorId: string; code: string }): Promise<Respuesta<unknown>>;
}

export type Estado = { ok: true; pantalla: Pantalla } | { ok: false; fallo: Fallo };

async function leerEstado(api: ApiMfa, etapa: Etapa, topeMs: number): Promise<Estado> {
  try {
    const nivel = await conTope(api.getAuthenticatorAssuranceLevel(), topeMs);
    if (nivel.error) return { ok: false, fallo: falloDeError(nivel.error, etapa) };
    const currentLevel = nivel.data?.currentLevel;
    // Ya es aal2: no hace falta saber qué factores tiene.
    if (currentLevel === "aal2") return { ok: true, pantalla: decidirPantalla([], currentLevel) };
    const factores = await conTope(api.listFactors(), topeMs);
    if (factores.error) return { ok: false, fallo: falloDeError(factores.error, etapa) };
    return { ok: true, pantalla: decidirPantalla(factores.data?.all, currentLevel) };
  } catch (error) {
    return { ok: false, fallo: falloDeError(error, etapa) };
  }
}

/** Qué pantalla toca ahora: el nivel de la sesión y, si hace falta, los factores. */
export function cargarEstado(api: ApiMfa, topeMs: number = TOPE_ACCION_MS): Promise<Estado> {
  return leerEstado(api, "cargar", topeMs);
}

export type Preparacion =
  /** Factor nuevo sin verificar: falta escanear el QR y escribir el primer código. */
  | { tipo: "lista"; factorId: string; qr: string | null; secreto: string; enlace: string | null }
  /** La cuenta ya no está para inscribir (otra pestaña terminó, por ejemplo). */
  | { tipo: "cambio"; pantalla: Pantalla }
  | { tipo: "fallo"; fallo: Fallo };

/**
 * Prepara un factor TOTP nuevo.
 *
 * Antes de inscribirlo quita los TOTP sin verificar que dejaron intentos
 * anteriores: Supabase no los borra al inscribir otro, cuentan para el máximo
 * de factores por cuenta y ninguno sirve ya (su QR no se terminó de usar). Se
 * relee el estado justo antes, por si en otra pestaña se verificó un factor
 * mientras tanto: entonces no se inscribe nada.
 *
 * Un colgado que ya no existe (mfa_factor_not_found) no frena nada; cualquier
 * otro fallo al quitarlo sí, para no seguir a ciegas.
 */
export async function prepararInscripcion(api: ApiMfa, ahora: Date, topeMs: number = TOPE_ACCION_MS): Promise<Preparacion> {
  const estado = await leerEstado(api, "preparar", topeMs);
  if (!estado.ok) return { tipo: "fallo", fallo: estado.fallo };
  if (estado.pantalla.tipo !== "inscripcion") return { tipo: "cambio", pantalla: estado.pantalla };

  try {
    for (const factorId of estado.pantalla.colgados) {
      const { error } = await conTope(api.unenroll({ factorId }), topeMs);
      if (!error) continue;
      const fallo = falloDeError(error, "preparar");
      if (fallo.motivo !== "factor_perdido") return { tipo: "fallo", fallo };
    }

    const { data, error } = await conTope(api.enroll({ factorType: "totp", friendlyName: nombreDeFactor(ahora) }), topeMs);
    if (error || !data) return { tipo: "fallo", fallo: falloDeError(error, "preparar") };

    const secreto = claveNormalizada(data.totp?.secret);
    // Sin id o sin clave no hay manera de terminar: es un fallo inesperado
    // (se reporta). El factor que haya quedado se quita en el próximo intento.
    if (typeof data.id !== "string" || data.id === "" || !secreto) {
      return { tipo: "fallo", fallo: falloDeError(null, "preparar") };
    }
    return {
      tipo: "lista",
      factorId: data.id,
      // Sin QR utilizable se sigue: la clave se puede escribir a mano.
      qr: qrComoDataUrl(data.totp.qr_code),
      secreto,
      enlace: enlaceOtpauth(data.totp.uri),
    };
  } catch (error) {
    return { tipo: "fallo", fallo: falloDeError(error, "preparar") };
  }
}

export type Verificacion = { ok: true } | { ok: false; fallo: Fallo };

/** Lo que se espera, como mucho, para releer el nivel después de un tope. */
const TOPE_RELECTURA_MS = 5_000;

/** Si la sesión ya es aal2. Ante cualquier duda, no: se enseña el fallo que ya había. */
async function sesionYaVerificada(api: ApiMfa, topeMs: number): Promise<boolean> {
  try {
    const { data } = await conTope(api.getAuthenticatorAssuranceLevel(), topeMs);
    return data?.currentLevel === "aal2";
  } catch {
    return false;
  }
}

/**
 * Verifica un código de seis dígitos contra el factor. Sin seis dígitos no se
 * llama a Supabase. Si sale bien, supabase-js ya guardó la sesión aal2 (en las
 * cookies de @supabase/ssr) y la página puede volver al panel.
 *
 * Un tope no dice que haya fallado: la petición sigue viva y puede terminar
 * bien un momento después (lib/auth/con-tope.ts). Antes de decir que tardó
 * demasiado se vuelve a leer el nivel, que en supabase-js espera a que la
 * verificación suelte la sesión.
 */
export async function verificarCodigo(
  api: ApiMfa,
  factorId: string,
  codigo: string,
  topeMs: number = TOPE_ACCION_MS,
): Promise<Verificacion> {
  if (!codigoCompleto(codigo)) return { ok: false, fallo: falloDeFormato() };
  try {
    const { error } = await conTope(api.challengeAndVerify({ factorId, code: codigo }), topeMs);
    return error ? { ok: false, fallo: falloDeError(error, "verificar") } : { ok: true };
  } catch (error) {
    const fallo = falloDeError(error, "verificar");
    if (fallo.motivo === "tope" && (await sesionYaVerificada(api, Math.min(topeMs, TOPE_RELECTURA_MS)))) return { ok: true };
    return { ok: false, fallo };
  }
}
