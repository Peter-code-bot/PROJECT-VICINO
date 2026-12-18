// Respuestas y lectura de peticiones de las funciones de pagos. Modulo puro
// (Request, Response, TextDecoder y TextEncoder existen en Deno y en Node 22).
import { esUuid } from "./contrato.ts";
import { ErrorPagos } from "./tipos.ts";

/** Las mismas de supabase/functions/delete-account/index.ts. */
export const cabecerasCors: Readonly<Record<string, string>> = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
});

/** Tope del cuerpo JSON de las funciones con usuario. */
export const MAX_CUERPO = 4 * 1024;

export function responder(status: number, cuerpo: { ok: boolean; error?: string; datos?: unknown }): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: {
      ...cabecerasCors,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function respuestaOk(datos: unknown): Response {
  return responder(200, { ok: true, datos });
}

/** Respuesta a la verificacion previa de CORS. */
export function respuestaOpciones(): Response {
  return new Response("ok", { headers: { ...cabecerasCors } });
}

function solicitudInvalida(): ErrorPagos {
  return new ErrorPagos("solicitud_invalida", 400);
}

/**
 * Lee el cuerpo como texto UTF-8 sin pasar de `max` bytes: corta la lectura en
 * cuanto se pasa, sin cargar el resto en memoria.
 */
export async function leerTexto(req: Request, max: number): Promise<string> {
  const declarado = req.headers.get("content-length");
  if (declarado !== null && /^\d+$/.test(declarado) && Number(declarado) > max) throw solicitudInvalida();
  if (req.body === null) return "";
  const lector = req.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await lector.cancel().catch(() => {});
        throw solicitudInvalida();
      }
      partes.push(value);
    }
  } catch (e) {
    if (e instanceof ErrorPagos) throw e;
    throw solicitudInvalida();
  }
  const junto = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    junto.set(p, pos);
    pos += p.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(junto);
  } catch {
    throw solicitudInvalida();
  }
}

/** JSON objeto de hasta 4 KB; cualquier otra cosa es solicitud_invalida. */
export async function leerCuerpo(req: Request): Promise<Record<string, unknown>> {
  const texto = await leerTexto(req, MAX_CUERPO);
  let valor: unknown;
  try {
    valor = JSON.parse(texto);
  } catch {
    throw solicitudInvalida();
  }
  if (valor === null || typeof valor !== "object" || Array.isArray(valor)) throw solicitudInvalida();
  return valor as Record<string, unknown>;
}

/**
 * Comparacion en tiempo constante, como la de supabase/functions/send-push/index.ts:
 * comparar secretos con === se rinde en el primer byte distinto.
 */
export function igualEnTiempoConstante(a: string, b: string): boolean {
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= (ba[i] as number) ^ (bb[i] as number);
  return diff === 0;
}

/** El valor de `Authorization: Bearer <x>`, o null. */
export function bearer(req: Request): string | null {
  const v = req.headers.get("authorization");
  if (v === null) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(v);
  return m ? (m[1] as string) : null;
}

/** Un campo uuid del cuerpo, o solicitud_invalida. */
export function campoUuid(cuerpo: Record<string, unknown>, campo: string): string {
  const v = cuerpo[campo];
  if (!esUuid(v)) throw solicitudInvalida();
  return v.toLowerCase();
}
