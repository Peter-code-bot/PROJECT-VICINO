/** Borrar en la conversacion: que se le pide a la base, y que se dice con lo que contesta. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Acciones = typeof import("./borrar-actions");

const NEGOCIO = "00000000-0000-4000-8000-00000000000a";
const CONV = "11111111-1111-4111-8111-111111111111";
const MENSAJE = "22222222-2222-4222-8222-222222222222";
/** La hora de lo ultimo que se veia, tal como la da la base: sin perder los microsegundos. */
const HASTA = "2026-12-24T18:00:00.123456+00:00";
const REDES = ["whatsapp", "instagram", "messenger"] as const;
const NO_SE_PUDO = { error: "No se pudo borrar. Inténtalo de nuevo en un momento." };

interface Opciones {
  /** Las bandejas encendidas. */
  encendidas?: Array<"WHATSAPP" | "META">;
  sinSesion?: boolean;
  frenado?: boolean;
  respuesta?: { data?: unknown; error?: { code: string; message: string } };
}

async function cargar({ encendidas = ["WHATSAPP", "META"], sinSesion, frenado, respuesta }: Opciones = {}) {
  for (const cual of ["WHATSAPP", "META"] as const) {
    if (encendidas.includes(cual)) process.env[`NEXT_PUBLIC_VICINO_BANDEJA_${cual}`] = "1";
    else delete process.env[`NEXT_PUBLIC_VICINO_BANDEJA_${cual}`];
  }
  const rpc: Array<[string, unknown]> = [];
  const cubetas: string[] = [];
  const revalidadas = espia<[string]>();
  const sentry = sentryEspia();
  const acciones = await cargarReal<Acciones>("app/(marketplace)/chat/borrar-actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: sinSesion ? null : { id: NEGOCIO } } }) },
          rpc: async (nombre: string, args: unknown) => {
            rpc.push([nombre, args]);
            return { data: respuesta?.data ?? null, error: respuesta?.error ?? null };
          },
        }),
      },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        enforce: async (_limite: unknown, cubeta: string) => {
          cubetas.push(cubeta);
          return frenado ? { ok: false, error: "Demasiadas solicitudes." } : { ok: true };
        },
      },
      "next/cache": { revalidatePath: revalidadas },
      "@sentry/nextjs": sentry,
    },
  });
  return { ...acciones, rpc, cubetas, revalidadas, sentry };
}

test("a la base se le pide borrar ese mensaje, o esa conversacion, con su red; y se vuelven a leer la lista y el hilo", async () => {
  for (const red of REDES) {
    const f = await cargar({ respuesta: { data: true } });
    assert.deepEqual(await f.borrarMensajeDeRed({ red, conversacionId: CONV, mensajeId: MENSAJE }), { ok: true });
    assert.deepEqual(await f.borrarConversacionDeRed({ red, conversacionId: CONV, hasta: HASTA }), { ok: true });
    assert.deepEqual(f.rpc, [
      ["borrar_mensaje_de_red", { p_red: red, p_mensaje_id: MENSAJE }],
      ["borrar_conversacion_de_red", { p_red: red, p_conversacion_id: CONV, p_hasta: HASTA }],
    ]);
    const suHilo = `/chat/${red === "whatsapp" ? "whatsapp" : "redes"}/${CONV}`;
    assert.deepEqual(f.revalidadas.llamadas, [["/chat"], [suHilo], ["/chat"], [suHilo]]);
    assert.deepEqual(f.cubetas, [`redes-borrar:${NEGOCIO}`, `redes-borrar:${NEGOCIO}`]);
  }
});

test("cada red depende de su bandeja, no de «Mis redes»: apagada no se borra nada; el piloto de WhatsApp sigue con la otra apagada", async () => {
  const llega = async (red: (typeof REDES)[number], encendidas: Opciones["encendidas"]) => {
    const f = await cargar({ encendidas, respuesta: { data: true } });
    return [await f.borrarConversacionDeRed({ red, conversacionId: CONV, hasta: HASTA }), f.rpc.length];
  };
  const apagada = [{ error: "Esta bandeja no está disponible." }, 0];
  assert.deepEqual(await llega("whatsapp", ["WHATSAPP"]), [{ ok: true }, 1]);
  assert.deepEqual(await llega("whatsapp", ["META"]), apagada);
  for (const red of ["instagram", "messenger"] as const) {
    assert.deepEqual(await llega(red, ["META"]), [{ ok: true }, 1]);
    assert.deepEqual(await llega(red, ["WHATSAPP"]), apagada);
  }
});

test("sin sesion, con el freno puesto o con datos raros no se le pide nada a la base", async () => {
  const sinSesion = await cargar({ sinSesion: true });
  assert.deepEqual(await sinSesion.borrarConversacionDeRed({ red: "whatsapp", conversacionId: CONV, hasta: HASTA }), { error: "Necesitas iniciar sesión." });
  const frenado = await cargar({ frenado: true });
  assert.deepEqual(await frenado.borrarConversacionDeRed({ red: "whatsapp", conversacionId: CONV, hasta: HASTA }), { error: "Demasiadas solicitudes." });
  const f = await cargar();
  for (const malo of [
    null,
    { red: "telegram", conversacionId: CONV, mensajeId: MENSAJE },
    { red: "whatsapp", conversacionId: "1", mensajeId: MENSAJE },
    { red: "whatsapp", conversacionId: CONV, mensajeId: "1" },
    { red: "whatsapp", conversacionId: CONV, mensajeId: MENSAJE, negocioId: NEGOCIO },
  ])
    assert.deepEqual(await f.borrarMensajeDeRed(malo), NO_SE_PUDO);
  // Sin la hora no se sabe que se veia: se podria borrar algo que nadie ha leido.
  for (const demas of [{}, { hasta: null }, { hasta: "infinity" }, { hasta: "2026-12-24" }, { hasta: HASTA, mensajeId: MENSAJE }])
    assert.deepEqual(await f.borrarConversacionDeRed({ red: "whatsapp", conversacionId: CONV, ...demas }), NO_SE_PUDO);
  for (const cargado of [sinSesion, frenado, f]) assert.deepEqual(cargado.rpc, []);
});

test("lo que ya no estaba cuenta como borrado", async () => {
  const f = await cargar({ respuesta: { data: false } });
  assert.deepEqual(await f.borrarMensajeDeRed({ red: "instagram", conversacionId: CONV, mensajeId: MENSAJE }), { ok: true });
});

test("lo que explica la base se dice tal cual; lo demas queda en Sentry y no se enseña", async () => {
  const conError = async (code: string, message: string) => {
    const f = await cargar({ respuesta: { error: { code, message } } });
    const resultado = await f.borrarMensajeDeRed({ red: "whatsapp", conversacionId: CONV, mensajeId: MENSAJE });
    assert.deepEqual(f.revalidadas.llamadas, [], "no cambio nada");
    return [resultado, f.sentry.captureException.llamadas.length];
  };
  const enCamino = "Ese mensaje se está enviando. Espera un momento.";
  assert.deepEqual(await conError("55000", enCamino), [{ error: enCamino }, 0]);
  assert.deepEqual(await conError("42501", "permiso"), [{ error: "Necesitas iniciar sesión." }, 0]);
  // La web puede llegar antes que la migracion.
  assert.deepEqual(await conError("PGRST202", "Could not find the function"), [NO_SE_PUDO, 1]);
  assert.deepEqual(await conError("57014", "canceling statement"), [NO_SE_PUDO, 1]);
});
