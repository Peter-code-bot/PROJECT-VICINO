/**
 * Un botón que falla porque la sesión se cerró: hay que decirlo y dejar entrar, y volver a
 * la misma pantalla. Antes el aviso pedía recargar o intentar otra vez, y no servía.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { crearCookiesFalsas } from "../cuentas/pruebas-entorno";
import { cargarReal } from "../pruebas/cargar-real";
import { MENSAJE_OTRA_VERSION, MENSAJE_SIN_RESPUESTA } from "../sin-lanzar";

const CERRADA = "Tu sesión se cerró. Entra otra vez para continuar.";
type Opciones = { id?: string; action?: { label: string; onClick: () => void } };

/** Falla una acción en esa pantalla, con Auth contestando eso. Devuelve los avisos y a dónde se va. */
async function fallar(mensaje: string, contesta: () => Promise<{ error: Error | null }>, ruta = "/hogar/silla?ref=qr") {
  const avisos: Array<[string, Opciones?]> = [];
  const viajes: string[] = [];
  const url = new URL(ruta, "https://vicino.test");
  const documento = crearCookiesFalsas();
  const { avisarError } = await cargarReal<typeof import("../avisar-error")>("lib/avisar-error.ts", {
    stubs: {
      sonner: { toast: { error: (texto: string, opciones?: Opciones) => { avisos.push([texto, opciones]); return opciones?.id ?? "a1"; } } },
      "@/lib/supabase/client": { createClient: () => ({ auth: { getUser: contesta } }) },
    },
    globales: { document: documento, window: { location: {
      pathname: url.pathname, search: url.search,
      assign: (a: string) => viajes.push(`va ${a}`), replace: (a: string) => viajes.push(`reemplaza ${a}`),
    } } },
  });
  avisarError(mensaje);
  const alInstante = avisos.length;
  await new Promise((listo) => setImmediate(listo));
  return { avisos, alInstante, viajes, textos: avisos.map(([texto]) => texto), cookies: () => documento.cookie };
}

const cerrada = async () => ({ error: new AuthSessionMissingError() });

test("si se pierde la respuesta porque la sesión se cerró, el mismo aviso lo dice y deja entrar", async () => {
  const { avisos, alInstante, viajes, textos, cookies } = await fallar(MENSAJE_SIN_RESPUESTA, cerrada);
  assert.equal(alInstante, 1, "no se espera a Auth para avisar");
  assert.deepEqual(textos, [MENSAJE_SIN_RESPUESTA, CERRADA]);
  assert.equal(avisos[1]?.[1]?.id, "a1", "reemplaza al anterior: no se quedan los dos");
  assert.equal(avisos[1]?.[1]?.action?.label, "Entrar");
  avisos[1]?.[1]?.action?.onClick();
  assert.deepEqual(viajes, [`reemplaza /login?next=${encodeURIComponent("/hogar/silla?ref=qr")}`]);
  assert.equal(cookies(), "vicino_cierre=fuera", "la pantalla de entrar también lo dice");
});

test("en una pantalla que se ve sin cuenta, «atrás» regresa a ella", async () => {
  const { avisos, viajes } = await fallar("No autenticado", cerrada, "/");
  avisos[0]?.[1]?.action?.onClick();
  assert.deepEqual(viajes, ["va /login?next=%2F"]);
});

test("si el servidor ya dice que falta entrar, sale un solo aviso con el botón", async () => {
  for (const mensaje of ["No autenticado", "Inicia sesión para guardar tus favoritos."]) {
    const { avisos, textos } = await fallar(mensaje, cerrada);
    assert.deepEqual(textos, [CERRADA]);
    assert.equal(avisos[0]?.[1]?.action?.label, "Entrar");
  }
});

test("una sesión que Auth ya no reconoce también está cerrada", async () => {
  const { textos } = await fallar("No se pudo guardar.", async () => ({ error: new AuthApiError("Session not found", 403, "session_not_found") }));
  assert.deepEqual(textos, ["No se pudo guardar.", CERRADA]);
});

test("con sesión, sin red o si Auth no contesta bien, el aviso se queda como estaba", async () => {
  for (const contesta of [
    async () => ({ error: null }),
    async () => ({ error: new AuthRetryableFetchError("Failed to fetch", 0) }),
    async () => ({ error: new AuthApiError("Too many requests", 429, "over_request_rate_limit") }),
    async () => { throw new Error("inesperado"); },
  ]) assert.deepEqual((await fallar("No se pudo guardar.", contesta)).textos, ["No se pudo guardar."]);
});

test("en una página de otra versión hay que recargar, no entrar", async () => {
  assert.deepEqual((await fallar(MENSAJE_OTRA_VERSION, cerrada)).textos, [MENSAJE_OTRA_VERSION]);
});
