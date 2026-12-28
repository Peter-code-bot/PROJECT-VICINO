import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { CODIGO_SIN_CONFIGURAR, MENSAJE_SIN_CONFIRMAR } from "../../../../lib/whatsapp/presentacion";

type Acciones = typeof import("./actions");

const NEGOCIO = "00000000-0000-4000-8000-00000000000a";
const CONV = "11111111-1111-4111-8111-111111111111";
const MENSAJE = "22222222-2222-4222-8222-222222222222";
const PAGINA = "100200300400500";
const CONTACTO = "8000000000000001";
const MID = "aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlE";
const DESTINO = { plataforma: "instagram", pagina_id: PAGINA, contacto_id: CONTACTO };
const PREPARADO = { ...DESTINO, mensaje_id: MENSAJE, texto: "Hola" };
/** La conecto el equipo. Las que conecta el vendedor se prueban en ../con-la-llave-de-la-tienda.test.ts. */
const CUENTA = { id: "33333333-3333-4333-8333-333333333333", plataforma: "instagram", pagina_id: PAGINA, origen: "equipo" };

type RespuestaRpc = { data?: unknown; error?: { code?: string; message?: string } };
type RespuestaMeta = { status?: number; json?: unknown } | Error;
const errorDeMeta = (code: number, error_subcode?: number): RespuestaMeta => ({
  status: 400,
  json: { error: { message: "sintetico", code, error_subcode } },
});
const TOKEN_OK: RespuestaMeta = { json: { access_token: "TOKEN-DE-LA-PAGINA" } };

interface Opciones {
  apagada?: boolean;
  sinToken?: boolean;
  sinSesion?: boolean;
  frenado?: boolean;
  rpc?: Record<string, RespuestaRpc | RespuestaRpc[]>;
  /** Lo que contesta Meta, en orden. */
  meta?: RespuestaMeta[];
}

async function cargar(o: Opciones = {}) {
  if (o.apagada) delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_META;
  else process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = "1";
  delete process.env.META_ACCESS_TOKEN;
  if (o.sinToken) delete process.env.WHATSAPP_ACCESS_TOKEN;
  else process.env.WHATSAPP_ACCESS_TOKEN = "TOKEN-DEL-SISTEMA";

  const rpc: Array<[string, unknown]> = [];
  const meta: Array<{ ruta: string; bearer: string | undefined; cuerpo: unknown }> = [];
  const cubetas: string[] = [];
  const despues: Array<() => Promise<void>> = [];
  const revalidadas = espia<[string]>();
  const sentry = sentryEspia();
  const respuestas = [...(o.meta ?? [TOKEN_OK, { json: { recipient_id: CONTACTO, message_id: MID } }])];

  const acciones = await cargarReal<Acciones>("app/(marketplace)/chat/redes/actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: o.sinSesion ? null : { id: NEGOCIO } } }) },
          rpc: async (nombre: string, args: unknown) => {
            rpc.push([nombre, args]);
            const r = o.rpc?.[nombre];
            const una = Array.isArray(r) ? r.shift() : r;
            return { data: una?.data ?? null, error: una?.error ?? null };
          },
          from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { canales_meta: CUENTA }, error: null }) }) }) }),
        }),
      },
      "@/lib/supabase/admin": {
        createAdminClient: () => {
          throw new Error("una cuenta del equipo no usa la credencial de servicio");
        },
      },
      "@/lib/rate-limit": {
        metaEnvioRateLimit: null,
        readHeavyRateLimit: null,
        enforce: async (_limite: unknown, cubeta: string) => {
          cubetas.push(cubeta);
          return o.frenado ? { ok: false, error: "Demasiadas solicitudes." } : { ok: true };
        },
      },
      "next/server": { after: (f: () => Promise<void>) => void despues.push(f) },
      "next/cache": { revalidatePath: revalidadas },
      "@sentry/nextjs": sentry,
    },
    globales: {
      fetch: async (url: string, init: RequestInit) => {
        meta.push({
          ruta: url.replace("https://graph.facebook.com/v27.0/", ""),
          bearer: (init.headers as Record<string, string>).Authorization,
          cuerpo: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        });
        const r = respuestas.shift();
        if (!r) throw new Error("llamada de mas a Meta");
        if (r instanceof Error) throw r;
        return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
      },
    },
  });
  const responder = (texto = "Hola") => acciones.responderRedes({ conversacionId: CONV, texto });
  const avisos = () => sentry.captureMessage.llamadas.length + sentry.captureException.llamadas.length;
  const cierres = () => rpc.filter(([nombre]) => nombre === "cerrar_envio_meta").map(([, args]) => args);
  return { acciones, responder, rpc, meta, cubetas, despues, revalidadas, sentry, avisos, cierres };
}

const LISTO = { preparar_envio_meta: { data: PREPARADO }, cerrar_envio_meta: { data: true } };

test("apagada, sin sesion, con el freno puesto o con datos raros no se prepara nada", async () => {
  const apagada = await cargar({ apagada: true });
  assert.deepEqual(await apagada.responder(), { ok: false, error: "La bandeja de Instagram y Messenger no está disponible." });
  assert.deepEqual(await apagada.acciones.marcarLeidaRedes({ conversacionId: CONV }), { ok: false });
  const sinSesion = await cargar({ sinSesion: true });
  assert.deepEqual(await sinSesion.responder(), { ok: false, error: "Necesitas iniciar sesión." });
  const frenado = await cargar({ frenado: true });
  assert.deepEqual(await frenado.responder(), { ok: false, error: "Demasiadas solicitudes." });
  assert.deepEqual(frenado.cubetas, [`redes-envio:${NEGOCIO}`]);
  const f = await cargar();
  assert.deepEqual(await f.responder("   "), { ok: false, error: "Escribe un mensaje." });
  for (const malo of [null, { conversacionId: "1", texto: "Hola" }, { conversacionId: CONV, texto: "Hola", extra: 1 }, { conversacionId: CONV, texto: "a".repeat(2001) }])
    assert.equal((await f.acciones.responderRedes(malo)).ok, false);
  for (const cargado of [apagada, sinSesion, frenado, f]) assert.deepEqual([cargado.rpc.length, cargado.meta.length], [0, 0]);
});

test("el recorrido completo: preparar, pedir el token de la pagina, mandar y cerrar con el id de Meta", async () => {
  const f = await cargar({ rpc: LISTO });
  assert.deepEqual(await f.responder("  Hola  "), { ok: true, mensajeId: MENSAJE });
  assert.deepEqual(f.rpc, [
    ["preparar_envio_meta", { p_conversacion_id: CONV, p_texto: "Hola" }],
    ["cerrar_envio_meta", { p_mensaje_id: MENSAJE, p_mid: MID }],
  ]);
  assert.deepEqual(f.meta, [
    { ruta: `${PAGINA}?fields=access_token`, bearer: "Bearer TOKEN-DEL-SISTEMA", cuerpo: undefined },
    { ruta: `${PAGINA}/messages`, bearer: "Bearer TOKEN-DE-LA-PAGINA", cuerpo: { recipient: { id: CONTACTO }, message: { text: "Hola" } } },
  ]);
  assert.deepEqual(f.revalidadas.llamadas.flat(), ["/chat", `/chat/redes/${CONV}`]);
  assert.equal(f.avisos(), 0);
});

test("lo que rechaza la base se dice tal cual; un error suyo inesperado, no", async () => {
  for (const code of ["55000", "22023", "P0002"]) {
    const f = await cargar({ rpc: { preparar_envio_meta: { error: { code, message: "La ventana de 24 horas cerró." } } } });
    assert.deepEqual(await f.responder(), { ok: false, error: "La ventana de 24 horas cerró." });
    assert.deepEqual([f.meta.length, f.avisos()], [0, 0]);
  }
  const caida = await cargar({ rpc: { preparar_envio_meta: { error: { code: "XX000", message: "boom" } } } });
  assert.deepEqual(await caida.responder(), { ok: false, error: "No se pudo enviar el mensaje. Intenta de nuevo en un momento." });
  assert.equal(caida.avisos(), 1);
});

test("si Meta lo rechaza queda fallido con su codigo; solo se avisa de lo que toca arreglar al equipo", async () => {
  for (const [respuesta, codigo, avisos] of [
    [errorDeMeta(10, 2534022), 2534022, 0],
    [errorDeMeta(551), 551, 0],
    [errorDeMeta(230), 230, 0],
    [errorDeMeta(613), 613, 0],
    [errorDeMeta(200), 200, 1],
    [errorDeMeta(190), 190, 1],
    [errorDeMeta(2018300), 2018300, 1],
    [errorDeMeta(100), 100, 1],
  ] as const) {
    const f = await cargar({ rpc: LISTO, meta: [TOKEN_OK, respuesta] });
    const r = await f.responder();
    assert.ok(!r.ok && !r.error.includes("sintetico"), "la persona no lee el error de Meta");
    assert.deepEqual(f.cierres(), [{ p_mensaje_id: MENSAJE, p_error_codigo: codigo, p_error_detalle: "HTTP 400: sintetico" }]);
    assert.equal(f.avisos(), avisos, String(codigo));
  }
});

test("si no se sabe si salio, se queda pendiente: no se cierra ni se invita a repetirlo", async () => {
  for (const respuesta of [new TypeError("fetch failed"), { status: 502, json: {} }, { json: { recipient_id: CONTACTO } }]) {
    const f = await cargar({ rpc: LISTO, meta: [TOKEN_OK, respuesta] });
    assert.deepEqual(await f.responder(), { ok: false, error: MENSAJE_SIN_CONFIRMAR });
    assert.deepEqual(f.cierres(), []);
    const contexto = f.sentry.captureMessage.llamadas[0]?.[1] as { fingerprint: string[] };
    assert.deepEqual(contexto.fingerprint, ["redes_envio_sin_confirmar", "sin-codigo"]);
    assert.deepEqual(f.revalidadas.llamadas.flat(), ["/chat", `/chat/redes/${CONV}`]);
  }
});

test("sin el token de la pagina no salio nada: queda fallido y se puede repetir, aunque no haya respuesta", async () => {
  for (const [respuesta, codigo] of [[errorDeMeta(190), 190], [new TypeError("fetch failed"), undefined]] as const) {
    const f = await cargar({ rpc: LISTO, meta: [respuesta] });
    const r = await f.responder();
    assert.ok(!r.ok && r.error !== MENSAJE_SIN_CONFIRMAR);
    assert.equal(f.meta.length, 1);
    assert.equal((f.cierres()[0] as { p_error_codigo?: number }).p_error_codigo, codigo);
  }
  const sinToken = await cargar({ rpc: LISTO, sinToken: true });
  const r = await sinToken.responder();
  assert.ok(!r.ok && /no está configurado/.test(r.error));
  assert.equal(sinToken.meta.length, 0);
  assert.equal((sinToken.cierres()[0] as { p_error_codigo: number }).p_error_codigo, CODIGO_SIN_CONFIGURAR);
  assert.equal(sinToken.avisos(), 1);
});

test("si la base falla al cerrar se intenta otra vez; el mensaje ya salio y asi se dice", async () => {
  const caida = { error: { code: "57P01", message: "caida" } };
  const alaSegunda = await cargar({ rpc: { ...LISTO, cerrar_envio_meta: [caida, { data: true }] } });
  assert.deepEqual(await alaSegunda.responder(), { ok: true, mensajeId: MENSAJE });
  assert.deepEqual([alaSegunda.cierres().length, alaSegunda.avisos()], [2, 0]);
  const nunca = await cargar({ rpc: { ...LISTO, cerrar_envio_meta: caida } });
  assert.deepEqual(await nunca.responder(), { ok: true, mensajeId: MENSAJE });
  assert.deepEqual([nunca.cierres().length, nunca.avisos()], [2, 1]);
});

test("marcar leida: la base contesta ya y el visto sale despues, sin hacer esperar", async () => {
  const f = await cargar({ rpc: { marcar_leida_conversacion_meta: { data: DESTINO } }, meta: [TOKEN_OK, { json: { recipient_id: CONTACTO } }] });
  assert.deepEqual(await f.acciones.marcarLeidaRedes({ conversacionId: CONV }), { ok: true });
  assert.deepEqual([f.meta.length, f.despues.length, f.cubetas], [0, 1, [`redes-leida:${NEGOCIO}`]]);
  assert.deepEqual(f.revalidadas.llamadas.flat(), ["/chat"]);
  await f.despues[0]?.();
  assert.deepEqual(f.meta[1], { ruta: `${PAGINA}/messages`, bearer: "Bearer TOKEN-DE-LA-PAGINA", cuerpo: { recipient: { id: CONTACTO }, sender_action: "mark_seen" } });
  assert.equal(f.avisos(), 0);
});

test("marcar leida: sin nada por leer no se le dice nada a Meta, y el fallo del visto solo importa si es de la llave o de un permiso", async () => {
  const alDia = await cargar({ rpc: { marcar_leida_conversacion_meta: { data: null } } });
  assert.deepEqual(await alDia.acciones.marcarLeidaRedes({ conversacionId: CONV }), { ok: true });
  assert.equal(alDia.despues.length, 0);
  for (const [respuesta, avisos] of [[errorDeMeta(200), 1], [errorDeMeta(190), 1], [errorDeMeta(551), 0], [errorDeMeta(230), 0], [new TypeError("fetch failed"), 0]] as const) {
    const f = await cargar({ rpc: { marcar_leida_conversacion_meta: { data: DESTINO } }, meta: [TOKEN_OK, respuesta] });
    await f.acciones.marcarLeidaRedes({ conversacionId: CONV });
    await f.despues[0]?.();
    assert.equal(f.avisos(), avisos);
  }
  const caida = await cargar({ rpc: { marcar_leida_conversacion_meta: { error: { code: "XX000", message: "boom" } } } });
  assert.deepEqual(await caida.acciones.marcarLeidaRedes({ conversacionId: CONV }), { ok: false });
  assert.equal(caida.avisos(), 1);
  assert.deepEqual(await caida.acciones.marcarLeidaRedes({ conversacionId: "x" }), { ok: false });
  assert.equal(caida.rpc.length, 1);
});
