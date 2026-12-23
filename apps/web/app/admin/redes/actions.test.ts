import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Acciones = typeof import("./actions");

const NEGOCIO = "00000000-0000-4000-8000-00000000000a";
const CANAL = "33333333-3333-4333-8333-333333333333";
const PAGINA = "100200300400500";
const INSTAGRAM = "17841400000000001";

type RespuestaRpc = { data?: unknown; error?: { code: string; message: string } };
type RespuestaMeta = { status?: number; json: unknown };

const pagina = (extra: object = { instagram_business_account: { id: INSTAGRAM } }): RespuestaMeta => ({
  json: { name: "Panaderia Ana", access_token: "TOKEN-DE-LA-PAGINA", ...extra },
});
const CUENTA: RespuestaMeta = { json: { username: "panaderia.ana" } };
const TOKEN: RespuestaMeta = { json: { access_token: "TOKEN-DE-LA-PAGINA" } };
const HECHO: RespuestaMeta = { json: { success: true } };
const rechazo = (code: number): RespuestaMeta => ({ status: 400, json: { error: { message: "sintetico", code } } });

interface Opciones {
  apagada?: true;
  admin?: false;
  frenado?: true;
  sinToken?: true;
  perfil?: null;
  /** Lo que contesta cada llamada a un RPC, en orden. Sin mas respuestas: todo bien. */
  rpc?: RespuestaRpc[];
  /** Lo que contesta Meta, en orden. */
  meta?: RespuestaMeta[];
}

async function cargar(o: Opciones = {}) {
  if (o.apagada) delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_META;
  else process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = "1";
  delete process.env.META_ACCESS_TOKEN;
  if (o.sinToken) delete process.env.WHATSAPP_ACCESS_TOKEN;
  else process.env.WHATSAPP_ACCESS_TOKEN = "TOKEN-DEL-SISTEMA";

  /** Todo lo que se le pide a la base y a Meta, en el orden en que pasa. */
  const pasos: string[] = [];
  const rpc: unknown[] = [];
  const cuerpos: unknown[] = [];
  const revalidadas = espia<[string]>();
  const sentry = sentryEspia();
  const respuestas = [...(o.meta ?? [])];
  const deRpc = [...(o.rpc ?? [])];

  const acciones = await cargarReal<Acciones>("app/admin/redes/actions.ts", {
    stubs: {
      "@/lib/auth/require-admin": {
        requireAdmin: async () => {
          if (o.admin === false) throw new Error("Forbidden");
          return {
            user: { id: "00000000-0000-4000-8000-00000000000d" },
            supabase: {
              from: () => ({
                select: () => ({
                  ilike: (_columna: string, valor: string) => ({
                    maybeSingle: async () => {
                      pasos.push(`perfil ${valor}`);
                      return {
                        data: o.perfil === null ? null : { id: NEGOCIO, es_vendedor: true, nombre_negocio: "Panaderia Ana", username: "ana" },
                        error: null,
                      };
                    },
                  }),
                }),
              }),
              rpc: async (nombre: string, args: { p_plataforma?: string }) => {
                pasos.push([nombre, args.p_plataforma].filter(Boolean).join(" "));
                rpc.push(args);
                const r = deRpc.shift();
                return { data: r?.data ?? null, error: r?.error ?? null };
              },
            },
          };
        },
      },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        enforce: async () => (o.frenado ? { ok: false, error: "Demasiadas solicitudes." } : { ok: true }),
      },
      "next/cache": { revalidatePath: revalidadas },
      "@sentry/nextjs": sentry,
    },
    globales: {
      fetch: async (url: string, init: RequestInit) => {
        const { Authorization } = init.headers as Record<string, string>;
        const ruta = url.replace("https://graph.facebook.com/v27.0/", "").split("?")[0];
        pasos.push(`${init.method} ${ruta} (${Authorization === "Bearer TOKEN-DE-LA-PAGINA" ? "pagina" : "sistema"})`);
        if (typeof init.body === "string") cuerpos.push(JSON.parse(init.body));
        const r = respuestas.shift();
        if (!r) throw new Error("llamada de mas a Meta");
        return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
      },
    },
  });
  const conectar = (campos: Record<string, string> = {}) => {
    const datos = new FormData();
    for (const [campo, valor] of Object.entries({ username: "@ana", pagina_id: PAGINA, ...campos })) datos.set(campo, valor);
    return acciones.conectarPagina({ ok: false, mensaje: null }, datos);
  };
  return { acciones, conectar, pasos, rpc, cuerpos, revalidadas, sentry };
}

const LEER = [`GET ${PAGINA} (sistema)`, `GET ${INSTAGRAM} (pagina)`];
const GUARDAR = ["conectar_canal_meta messenger", "conectar_canal_meta instagram"];
const PEDIR_AVISOS = `POST ${PAGINA}/subscribed_apps (pagina)`;

test("apagada, sus acciones no existen: una pestaña que se quedó abierta no toca ni la base ni Meta", async () => {
  const f = await cargar({ apagada: true });
  const respuestas = [await f.conectar(), await f.acciones.cambiarEstadoCanalMeta(CANAL, false), await f.acciones.eliminarCanalMeta(CANAL)];
  for (const r of respuestas) assert.deepEqual(r, { ok: false, mensaje: "La bandeja de Instagram y Messenger no está disponible." });
  assert.deepEqual(f.pasos, []);
});

test("sin rol admin, con el freno puesto o con datos raros no se toca ni la base ni Meta", async () => {
  const soloAdmin = { ok: false, mensaje: "Solo un administrador puede hacer esto." };
  const sinRol = await cargar({ admin: false });
  assert.deepEqual(await sinRol.conectar(), soloAdmin);
  assert.deepEqual(await sinRol.acciones.cambiarEstadoCanalMeta(CANAL, false), soloAdmin);
  assert.deepEqual(await sinRol.acciones.eliminarCanalMeta(CANAL), soloAdmin);

  const frenado = await cargar({ frenado: true });
  assert.deepEqual(await frenado.conectar(), { ok: false, mensaje: "Demasiadas solicitudes." });

  const f = await cargar();
  assert.match((await f.conectar({ username: "ana maria" })).mensaje ?? "", /usuario/);
  assert.match((await f.conectar({ pagina_id: "facebook.com/ana" })).mensaje ?? "", /página/);
  const malos = { ok: false, mensaje: "Datos inválidos." };
  assert.deepEqual(await f.acciones.cambiarEstadoCanalMeta("no-es-uuid", false), malos);
  assert.deepEqual(await f.acciones.cambiarEstadoCanalMeta(CANAL, "si" as unknown as boolean), malos);
  assert.deepEqual(await f.acciones.eliminarCanalMeta("x"), malos);

  for (const cargado of [sinRol, frenado, f]) assert.deepEqual(cargado.pasos, []);
});

test("sin ese negocio, sin token en el servidor o si Meta no deja leer la página, no se guarda nada", async () => {
  const sinNegocio = await cargar({ perfil: null });
  assert.deepEqual(await sinNegocio.conectar(), { ok: false, mensaje: "No hay ningún perfil con el usuario @ana." });

  const sinToken = await cargar({ sinToken: true });
  assert.match((await sinToken.conectar()).mensaje ?? "", /token de Meta/);

  const sinPermiso = await cargar({ meta: [rechazo(200)] });
  const r = await sinPermiso.conectar();
  assert.equal(r.ok, false);
  assert.match(r.mensaje ?? "", /^Meta no dejó leer esa página: .*código 200/);

  for (const cargado of [sinNegocio, sinToken, sinPermiso]) assert.deepEqual([cargado.rpc, cargado.revalidadas.llamadas], [[], []]);
});

test("conectar: lee la página y su Instagram, guarda los dos y solo entonces pide los avisos", async () => {
  const f = await cargar({ meta: [pagina(), CUENTA, HECHO] });
  assert.deepEqual(await f.conectar(), { ok: true, mensaje: "Messenger e Instagram conectados a Panaderia Ana." });
  // Un aviso que llegara antes de guardar la cuenta se perderia.
  assert.deepEqual(f.pasos, ["perfil ana", ...LEER, ...GUARDAR, PEDIR_AVISOS]);
  assert.deepEqual(f.rpc, [
    { p_negocio_id: NEGOCIO, p_plataforma: "messenger", p_cuenta_id: PAGINA, p_pagina_id: PAGINA, p_nombre_mostrado: "Panaderia Ana" },
    { p_negocio_id: NEGOCIO, p_plataforma: "instagram", p_cuenta_id: INSTAGRAM, p_pagina_id: PAGINA, p_nombre_mostrado: "@panaderia.ana" },
  ]);
  assert.match(JSON.stringify(f.cuerpos), /messages/);
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"]]);
});

test("una página sin Instagram profesional conecta solo Messenger, y lo dice", async () => {
  const f = await cargar({ meta: [pagina({}), HECHO] });
  const r = await f.conectar();
  assert.equal(r.ok, true);
  assert.match(r.mensaje ?? "", /^Messenger conectado a Panaderia Ana\. .*Instagram/);
  assert.deepEqual(f.pasos, ["perfil ana", LEER[0], GUARDAR[0], PEDIR_AVISOS]);
});

test("si una cuenta choca, la otra queda conectada con sus avisos y se dice qué pasó con cada una", async () => {
  const f = await cargar({
    meta: [pagina(), CUENTA, HECHO],
    rpc: [{ data: CANAL }, { error: { code: "23505", message: "Ese negocio ya tiene otra cuenta conectada." } }],
  });
  assert.deepEqual(await f.conectar(), {
    ok: false,
    mensaje: "Messenger conectado a Panaderia Ana. Instagram: Ese negocio ya tiene otra cuenta conectada.",
  });
  assert.equal(f.pasos.at(-1), PEDIR_AVISOS);
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"]]);

  const ajena = { error: { code: "23505", message: "Esa cuenta ya está conectada a otro negocio." } };
  const ninguna = await cargar({ meta: [pagina(), CUENTA], rpc: [ajena, ajena] });
  const r = await ninguna.conectar();
  assert.equal(r.ok, false);
  assert.match(r.mensaje ?? "", /otro negocio/);
  assert.equal(ninguna.pasos.at(-1), GUARDAR[1], "los avisos de la pagina de otro no se tocan");
});

test("si Meta no activa los avisos, la cuenta queda guardada y se pide conectarla otra vez", async () => {
  const f = await cargar({ meta: [pagina(), CUENTA, rechazo(200)] });
  const r = await f.conectar();
  assert.equal(r.ok, false);
  assert.match(r.mensaje ?? "", /^Messenger e Instagram conectados a Panaderia Ana\. .*avisos.*código 200.*otra vez/);
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"]]);
});

test("un fallo de la base que no es para la persona no se enseña y se avisa a Sentry", async () => {
  const roto = { error: { code: "57P01", message: "terminating connection" } };
  const f = await cargar({ meta: [pagina({})], rpc: [roto] });
  assert.deepEqual(await f.conectar(), { ok: false, mensaje: "Messenger: No se pudo completar. Intenta de nuevo." });
  assert.equal(f.sentry.captureException.llamadas.length, 1);
});

test("pausar y reactivar no hablan con Meta; un canal que ya no existe se dice", async () => {
  const f = await cargar({ rpc: [{ data: true }, { data: true }, { data: false }] });
  const pausa = await f.acciones.cambiarEstadoCanalMeta(CANAL, false);
  assert.equal(pausa.ok, true);
  assert.match(pausa.mensaje ?? "", /se sigue guardando/);
  assert.equal((await f.acciones.cambiarEstadoCanalMeta(CANAL, true)).ok, true);
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"], ["/admin/redes"]], "la pantalla dice como quedo");
  assert.deepEqual(f.rpc, [
    { p_canal_id: CANAL, p_activo: false },
    { p_canal_id: CANAL, p_activo: true },
  ]);
  assert.deepEqual(await f.acciones.cambiarEstadoCanalMeta(CANAL, true), { ok: false, mensaje: "No se encontró esa cuenta." });
  assert.deepEqual(f.pasos, Array(3).fill("cambiar_estado_canal_meta"));
});

test("desconectar: los avisos de la página se quitan solo cuando ya no le queda otra cuenta", async () => {
  const queda = await cargar({ rpc: [{ data: { pagina_id: PAGINA, quedan: true } }] });
  assert.deepEqual(await queda.acciones.eliminarCanalMeta(CANAL), {
    ok: true,
    mensaje: "Cuenta desconectada; sus conversaciones y mensajes se borraron.",
  });
  assert.deepEqual(queda.pasos, ["eliminar_canal_meta"]);

  const ultima = await cargar({ rpc: [{ data: { pagina_id: PAGINA, quedan: false } }], meta: [TOKEN, HECHO] });
  assert.equal((await ultima.acciones.eliminarCanalMeta(CANAL)).ok, true);
  assert.deepEqual(ultima.pasos, ["eliminar_canal_meta", LEER[0], `DELETE ${PAGINA}/subscribed_apps (pagina)`]);
  assert.deepEqual(ultima.revalidadas.llamadas, [["/admin/redes"]]);

  const noEsta = await cargar({ rpc: [{ data: null }] });
  assert.deepEqual(await noEsta.acciones.eliminarCanalMeta(CANAL), { ok: false, mensaje: "No se encontró esa cuenta." });
});

test("desconectar: si Meta no quita los avisos, la cuenta ya no está y se dice que seguirán llegando", async () => {
  const ultima = { data: { pagina_id: PAGINA, quedan: false } };
  for (const o of [{ meta: [rechazo(190)] }, { meta: [TOKEN, rechazo(200)] }, { sinToken: true as const }]) {
    const f = await cargar({ ...o, rpc: [ultima] });
    const r = await f.acciones.eliminarCanalMeta(CANAL);
    assert.equal(r.ok, true);
    assert.match(r.mensaje ?? "", /se borraron\. .*avisos.*no se guardan/);
    assert.equal(f.sentry.captureMessage.llamadas.length, 1, "hay que quitarlos a mano: que quede constancia");
    assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"]]);
  }
});
