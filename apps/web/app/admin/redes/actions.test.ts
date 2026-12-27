import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Acciones = typeof import("./actions");

const NEGOCIO = "00000000-0000-4000-8000-00000000000a";
/** Quien administra, segun su sesion. */
const QUIEN = "00000000-0000-4000-8000-00000000000d";
/** La de seguridad del panel, inventada en cada corrida. */
const CLAVE = randomBytes(12).toString("hex");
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
/** Como estaban todas antes de que las tiendas conectaran las suyas: sin decir quien ni como esta. */
const DEL_EQUIPO = { id: CANAL, negocio_id: NEGOCIO, plataforma: "messenger", cuenta_id: PAGINA, pagina_id: PAGINA };
const deSuTienda = (conexion: string) => ({ ...DEL_EQUIPO, origen: "vendedor", conexion });
const rechazo = (code: number): RespuestaMeta => ({ status: 400, json: { error: { message: "sintetico", code } } });

interface Opciones {
  /** La bandeja de Instagram y Messenger. */
  apagada?: true;
  /** La de WhatsApp, encendida. */
  whatsapp?: true;
  /** «Mis redes» no deja conectar a nadie. */
  sinConectar?: true;
  admin?: false;
  frenado?: true;
  sinToken?: true;
  perfil?: null;
  /** Las cuentas que hay en la base. */
  cuentas?: Array<Record<string, string>>;
  /** La lectura de cuentas que falla: la que las busca por esta columna. */
  sinLeer?: "id" | "negocio_id" | "pagina_id";
  /** Lo que contesta cada llamada a un RPC, en orden. Sin mas respuestas: todo bien. */
  rpc?: RespuestaRpc[];
  /** Lo que contesta Meta, en orden. */
  meta?: RespuestaMeta[];
}

async function cargar(o: Opciones = {}) {
  if (o.apagada) delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_META;
  else process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = "1";
  if (o.whatsapp) process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = "1";
  else delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP;
  if (o.sinConectar) delete process.env.NEXT_PUBLIC_VICINO_CONECTAR_REDES;
  else process.env.NEXT_PUBLIC_VICINO_CONECTAR_REDES = "1";
  delete process.env.META_ACCESS_TOKEN;
  process.env.ADMIN_SECURITY_PASSWORD = CLAVE;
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
  let cuentas = o.cuentas ?? [DEL_EQUIPO];
  type Argumentos = { p_plataforma?: string; p_canal_id?: string };
  /** `quien`: vacio es la sesion de quien administra; si no, el servidor. */
  const llamar = (quien = "") => async (nombre: string, args: Argumentos) => {
    pasos.push([quien, nombre, args.p_plataforma].filter(Boolean).join(" "));
    rpc.push(args);
    const r = deRpc.shift();
    if (nombre === "eliminar_canal_meta") cuentas = cuentas.filter(({ id }) => id !== args.p_canal_id);
    return { data: r?.data ?? null, error: r?.error ?? null };
  };

  const acciones = await cargarReal<Acciones>("app/admin/redes/actions.ts", {
    stubs: {
      "@/lib/auth/require-admin": {
        requireAdmin: async () => {
          if (o.admin === false) throw new Error("Forbidden");
          return {
            user: { id: QUIEN },
            supabase: {
              from: (tabla: string) => ({
                select: () => ({
                  eq: (columna: string, valor: string) => {
                    pasos.push(`${tabla} por ${columna}`);
                    const leidas = o.sinLeer === columna
                      ? { data: null, error: { code: "57P01", message: "terminating connection" } }
                      : { data: cuentas.filter((cuenta) => cuenta[columna] === valor), error: null };
                    return Object.assign(Promise.resolve(leidas), { maybeSingle: async () => ({ ...leidas, data: leidas.data?.[0] ?? null }) });
                  },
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
              rpc: llamar(),
            },
          };
        },
      },
      "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: llamar("servidor") }) },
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
  const habilitar = (usuario: string) => acciones.habilitarTienda(usuario, CLAVE);
  const quitar = (negocioId = NEGOCIO) => acciones.deshabilitarTienda(negocioId, CLAVE);
  return { acciones, conectar, habilitar, quitar, pasos, rpc, cuerpos, revalidadas, sentry };
}
type Cargado = Awaited<ReturnType<typeof cargar>>;

const LEER = [`GET ${PAGINA} (sistema)`, `GET ${INSTAGRAM} (pagina)`];
const YA_TIENE = "canales_meta por negocio_id";
const DE_QUIEN_ES = "canales_meta por id";
const GUARDAR = ["conectar_canal_meta messenger", "conectar_canal_meta instagram"];
const PEDIR_AVISOS = `POST ${PAGINA}/subscribed_apps (pagina)`;

test("apagada, sus acciones no existen: una pestaña que se quedó abierta no toca ni la base ni Meta", async () => {
  for (const opciones of [{ apagada: true }, { apagada: true, whatsapp: true }] as const) {
    const f = await cargar(opciones);
    const respuestas = [await f.conectar(), await f.acciones.cambiarEstadoCanalMeta(CANAL, false), await f.acciones.eliminarCanalMeta(CANAL)];
    for (const r of respuestas) assert.deepEqual(r, { ok: false, mensaje: "La bandeja de Instagram y Messenger no está disponible." });
    assert.deepEqual(f.pasos, []);
  }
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
  assert.match((await f.habilitar("ana maria")).mensaje ?? "", /usuario/);
  for (const nada of ["", undefined, [["ana"]]]) assert.match((await f.habilitar(nada as string)).mensaje ?? "", /^Escribe el usuario/);
  assert.deepEqual(await f.quitar("x"), malos);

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
  assert.deepEqual(f.pasos, ["perfil ana", ...LEER, YA_TIENE, ...GUARDAR, PEDIR_AVISOS]);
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
  assert.deepEqual(f.pasos, ["perfil ana", LEER[0], YA_TIENE, GUARDAR[0], PEDIR_AVISOS]);
});

test("conectar no toca una que conectó su tienda, aunque ya la haya soltado: lo dice y sigue con la otra", async () => {
  for (const [conexion, suya] of [
    ["bien", "Messenger: esa cuenta la conectó su tienda, y solo ella la conecta o la quita, desde «Mis redes»."],
    ["desconectada", "Messenger: esa cuenta la conectó su tienda, y ya la desconectó. Ella la puede volver a conectar desde «Mis redes». " +
      "Para conectarla aquí, primero quítala de la lista: se borran sus conversaciones."],
  ] as const) {
    const conInstagram = await cargar({ cuentas: [deSuTienda(conexion)], meta: [pagina(), CUENTA, HECHO] });
    assert.deepEqual(await conInstagram.conectar(), { ok: false, mensaje: `Instagram conectado a Panaderia Ana. ${suya}` });
    assert.deepEqual(conInstagram.pasos, ["perfil ana", ...LEER, YA_TIENE, GUARDAR[1], PEDIR_AVISOS]);

    const sola = await cargar({ cuentas: [deSuTienda(conexion)], meta: [pagina({})] });
    assert.deepEqual(await sola.conectar(), { ok: false, mensaje: suya });
    assert.deepEqual([sola.pasos.at(-1), sola.revalidadas.llamadas], [YA_TIENE, []], "tampoco se tocan los avisos de su página");
  }
  // Con otra cuenta de esa red, quien contesta es la base.
  const otra = await cargar({
    cuentas: [{ ...deSuTienda("bien"), cuenta_id: "100200300400999", pagina_id: "100200300400999" }],
    meta: [pagina({})], rpc: [{ error: { code: "23505", message: "Ese negocio ya tiene otra cuenta conectada." } }],
  });
  assert.deepEqual(await otra.conectar(), { ok: false, mensaje: "Messenger: Ese negocio ya tiene otra cuenta conectada." });

  const sinBase = await cargar({ sinLeer: "negocio_id", meta: [pagina({})] });
  assert.deepEqual(await sinBase.conectar(), { ok: false, mensaje: "No se pudo completar. Intenta de nuevo." });
  assert.deepEqual([sinBase.rpc, sinBase.sentry.captureException.llamadas.length], [[], 1]);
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
  const suInstagram = { ...DEL_EQUIPO, id: "44444444-4444-4444-8444-444444444444", plataforma: "instagram", cuenta_id: INSTAGRAM };
  const queda = await cargar({ cuentas: [DEL_EQUIPO, suInstagram], rpc: [{ data: { pagina_id: PAGINA, quedan: true } }] });
  assert.deepEqual(await queda.acciones.eliminarCanalMeta(CANAL), {
    ok: true,
    mensaje: "Cuenta desconectada; sus conversaciones y mensajes se borraron.",
  });
  assert.deepEqual(queda.pasos, [DE_QUIEN_ES, "eliminar_canal_meta", "canales_meta por pagina_id"]);

  const ultima = await cargar({ rpc: [{ data: { pagina_id: PAGINA, quedan: false } }], meta: [TOKEN, HECHO] });
  assert.equal((await ultima.acciones.eliminarCanalMeta(CANAL)).ok, true);
  assert.deepEqual(ultima.pasos, [DE_QUIEN_ES, "eliminar_canal_meta", LEER[0], `DELETE ${PAGINA}/subscribed_apps (pagina)`]);
  assert.deepEqual(ultima.revalidadas.llamadas, [["/admin/redes"]]);

  // Se fue antes de tocar el boton, o justo en medio.
  for (const [cuentas, pasos] of [[[], [DE_QUIEN_ES]], [[DEL_EQUIPO], [DE_QUIEN_ES, "eliminar_canal_meta"]]] as const) {
    const noEsta = await cargar({ cuentas: [...cuentas], rpc: [{ data: null }] });
    assert.deepEqual(await noEsta.acciones.eliminarCanalMeta(CANAL), { ok: false, mensaje: "No se encontró esa cuenta." });
    assert.deepEqual(noEsta.pasos, pasos);
  }
});

test("desconectar: una que su tienda ya soltó no necesita los avisos de la página; si no se sabe, se dejan", async () => {
  const soltada = { ...deSuTienda("desconectada"), id: "55555555-5555-4555-8555-555555555555" };
  const instagram = { ...DEL_EQUIPO, plataforma: "instagram", cuenta_id: INSTAGRAM };
  const rpc = () => [{ data: { pagina_id: PAGINA, quedan: true } }];
  const f = await cargar({ cuentas: [instagram, soltada], rpc: rpc(), meta: [TOKEN, HECHO] });
  assert.equal((await f.acciones.eliminarCanalMeta(CANAL)).ok, true);
  assert.equal(f.pasos.at(-1), `DELETE ${PAGINA}/subscribed_apps (pagina)`);

  for (const conexion of ["bien", "reconectar", "conectando"]) {
    const enUso = await cargar({ cuentas: [instagram, { ...soltada, conexion }], rpc: rpc() });
    assert.equal((await enUso.acciones.eliminarCanalMeta(CANAL)).ok, true);
    assert.equal(enUso.pasos.at(-1), "canales_meta por pagina_id", conexion);
  }
  const sinSaber = await cargar({ cuentas: [instagram, soltada], sinLeer: "pagina_id", rpc: rpc() });
  assert.equal((await sinSaber.acciones.eliminarCanalMeta(CANAL)).ok, true, "la cuenta ya se borró");
  assert.deepEqual([sinSaber.pasos.at(-1), sinSaber.sentry.captureException.llamadas.length], ["canales_meta por pagina_id", 1]);
});

test("quitar: la que su tienda ya soltó se borra y a Meta no se le pide nada, que ahí no llega el token de VICINO", async () => {
  const f = await cargar({ cuentas: [deSuTienda("desconectada")], rpc: [{ data: { pagina_id: PAGINA, quedan: false } }] });
  assert.deepEqual(await f.acciones.eliminarCanalMeta(CANAL), { ok: true, mensaje: "Cuenta quitada; sus conversaciones y mensajes se borraron." });
  assert.deepEqual([f.pasos, f.rpc], [[DE_QUIEN_ES, "eliminar_canal_meta"], [{ p_canal_id: CANAL }]]);
  assert.deepEqual([f.revalidadas.llamadas, f.sentry.captureMessage.llamadas], [[["/admin/redes"]], []]);
});

test("desconectar: una que conectó su tienda solo la quita ella; el equipo la puede pausar", async () => {
  for (const conexion of ["conectando", "bien", "reconectar", "falta_permiso", "mensajes_apagados"]) {
    const f = await cargar({ cuentas: [deSuTienda(conexion)], rpc: [{ data: true }] });
    assert.deepEqual(await f.acciones.eliminarCanalMeta(CANAL), {
      ok: false, mensaje: "Esta cuenta la conectó su tienda: solo ella la desconecta, desde «Mis redes». Aquí la puedes pausar.",
    });
    assert.deepEqual([f.pasos, f.revalidadas.llamadas], [[DE_QUIEN_ES], []], "ni la base ni Meta se tocan");
    assert.equal((await f.acciones.cambiarEstadoCanalMeta(CANAL, false)).ok, true);
  }
  // Sin saber de quien es, tampoco se borra.
  const sinBase = await cargar({ sinLeer: "id" });
  assert.deepEqual(await sinBase.acciones.eliminarCanalMeta(CANAL), { ok: false, mensaje: "No se pudo completar. Intenta de nuevo." });
  assert.deepEqual([sinBase.pasos, sinBase.sentry.captureException.llamadas.length], [[DE_QUIEN_ES], 1]);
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

test("quién puede conectar sus redes: se agrega por su usuario y se quita de la lista, y lo hace el servidor a nombre de quien administra", async () => {
  // Con cualquiera de las dos bandejas hay redes que conectar, y la lista cuenta para todas.
  for (const opciones of [{}, { whatsapp: true }, { apagada: true, whatsapp: true }] as const) {
    const f = await cargar(opciones);
    assert.deepEqual(await f.habilitar("@ana"), { ok: true, mensaje: "Panaderia Ana ya puede conectar sus redes." });
    assert.deepEqual(await f.quitar(), { ok: true, mensaje: "Esa tienda ya no está en la lista. Las redes que ya tenía conectadas siguen igual." });
    assert.deepEqual(f.pasos, ["perfil ana", "servidor habilitar_redes_de_vendedor", "servidor habilitar_redes_de_vendedor"]);
    assert.deepEqual(f.rpc, [true, false].map((p_habilitado) => ({ p_actor_id: QUIEN, p_negocio_id: NEGOCIO, p_habilitado })), "la clave no va a la base");
    assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"], ["/admin/redes"]]);
  }

  const sinNegocio = await cargar({ perfil: null });
  assert.deepEqual(await sinNegocio.habilitar("ana"), { ok: false, mensaje: "No hay ningún perfil con el usuario @ana." });
  assert.deepEqual(sinNegocio.rpc, []);

  const noVende = { error: { code: "22023", message: "Ese perfil no existe o no tiene el modo vendedor activo." } };
  const roto = { error: { code: "57P01", message: "terminating connection" } };
  // La base sin 20261231001300, que no conoce la que recibe quien lo pide.
  const sinLaNueva = { error: { code: "PGRST202", message: "Could not find the function" } };
  for (const [error, mensaje, aSentry] of [
    [noVende, noVende.error.message, 0], [roto, "No se pudo completar. Intenta de nuevo.", 2], [sinLaNueva, "No se pudo completar. Intenta de nuevo.", 2],
  ] as const) {
    const g = await cargar({ rpc: [error, error] });
    for (const r of [await g.habilitar("ana"), await g.quitar()]) assert.deepEqual(r, { ok: false, mensaje });
    assert.deepEqual([g.revalidadas.llamadas, g.sentry.captureException.llamadas.length], [[], aSentry]);
  }
});

test("abrir a todas pide la clave del panel, y lo hace el servidor a nombre de quien administra", async () => {
  const f = await cargar();
  assert.deepEqual(await f.acciones.abrirATodas(true, CLAVE), { ok: true, mensaje: "Listo: cualquier tienda ya puede conectar sus redes." });
  assert.deepEqual(await f.acciones.abrirATodas(false, CLAVE), {
    ok: true, mensaje: "Listo: solo las tiendas de la lista pueden conectar sus redes. Las que ya estaban conectadas siguen igual.",
  });
  assert.deepEqual(f.pasos, ["servidor abrir_redes_a_todos", "servidor abrir_redes_a_todos"]);
  assert.deepEqual(f.rpc, [{ p_actor_id: QUIEN, p_abierto: true }, { p_actor_id: QUIEN, p_abierto: false }], "la clave no va a la base");
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/redes"], ["/admin/redes"]]);

  const roto = { error: { code: "57P01", message: "terminating connection" } };
  const sinRol = { error: { code: "42501", message: "Solo un administrador puede cambiar esto." } };
  for (const [error, mensaje, aSentry] of [[roto, "No se pudo completar. Intenta de nuevo.", 1], [sinRol, "Solo un administrador puede hacer esto.", 0]] as const) {
    const g = await cargar({ rpc: [error] });
    assert.deepEqual(await g.acciones.abrirATodas(true, CLAVE), { ok: false, mensaje });
    assert.deepEqual([g.revalidadas.llamadas, g.sentry.captureException.llamadas.length], [[], aSentry]);
  }
});

/** Lo que cambia quién puede conectar, y con qué nombre queda anotada la clave que no era. */
const QUIEN_PUEDE: ReadonlyArray<[que: string, hacer: (f: Cargado, clave: string) => Promise<unknown>, accion: string]> = [
  ["abrir a todas", (f, clave) => f.acciones.abrirATodas(true, clave), "abrir_redes_a_todos"],
  ["dejar solo la lista", (f, clave) => f.acciones.abrirATodas(false, clave), "abrir_redes_a_todos"],
  ["agregar una", (f, clave) => f.acciones.habilitarTienda("@ana", clave), "habilitar_redes_de_vendedor"],
  ["quitar una", (f, clave) => f.acciones.deshabilitarTienda(NEGOCIO, clave), "habilitar_redes_de_vendedor"],
];

test("sin la clave, sin rol, con el freno puesto o sin nada que conectar no se cambia quién puede: ni una tienda, ni todas", async (t) => {
  // La clave que no es deja su renglon en la consola del servidor, sin decir cual era.
  const consola: unknown[][] = [];
  t.mock.method(console, "warn", (...que: unknown[]) => { consola.push(que); });
  const CASOS: Array<[caso: string, opciones: Opciones, clave: unknown, mensaje: string]> = [
    ["con otra clave", {}, `${CLAVE}0`, "Clave de seguridad incorrecta."],
    ["sin escribirla", {}, "", "Escribe la clave de seguridad para confirmar."],
    ["sin mandarla", {}, undefined, "Escribe la clave de seguridad para confirmar."],
    ["con algo que no es texto", {}, [CLAVE], "Escribe la clave de seguridad para confirmar."],
    ["sin rol", { admin: false }, CLAVE, "Solo un administrador puede hacer esto."],
    ["con el freno puesto", { frenado: true }, CLAVE, "Demasiadas solicitudes."],
    ["con «Mis redes» apagada", { sinConectar: true, whatsapp: true }, CLAVE, "Conectar redes no está disponible."],
    ["sin ninguna bandeja", { apagada: true }, CLAVE, "Conectar redes no está disponible."],
  ];
  for (const [que, hacer, accion] of QUIEN_PUEDE) {
    for (const [caso, opciones, clave, mensaje] of CASOS) {
      const f = await cargar(opciones);
      consola.length = 0;
      assert.deepEqual(await hacer(f, clave as string), { ok: false, mensaje }, `${que}, ${caso}`);
      assert.deepEqual([f.pasos, f.revalidadas.llamadas], [[], []], `${que}, ${caso}`);
      if (caso !== "con otra clave") continue;
      assert.equal((JSON.parse(String(consola[0]?.[1])) as { action: string }).action, accion, que);
      assert.ok(!JSON.stringify(consola).includes(CLAVE), que);
    }
  }
  const f = await cargar();
  assert.deepEqual(await f.acciones.abrirATodas("si" as unknown as boolean, CLAVE), { ok: false, mensaje: "Datos inválidos." });
  assert.deepEqual(f.pasos, []);
});

test("los intentos con la clave se cuentan juntos: al llegar al tope tampoco sirve la buena, para ninguna", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = await cargar();
  for (let intento = 0; intento < 10; intento++) {
    const [que, hacer] = QUIEN_PUEDE[intento % QUIEN_PUEDE.length]!;
    assert.deepEqual(await hacer(f, "otra"), { ok: false, mensaje: "Clave de seguridad incorrecta." }, `${que}, intento ${intento + 1}`);
  }
  for (const [que, hacer] of QUIEN_PUEDE) assert.deepEqual(await hacer(f, CLAVE), { ok: false, mensaje: "Demasiados intentos. Espera unos minutos." }, que);
  assert.deepEqual(f.pasos, []);
});

test("un usuario mal escrito no gasta intentos de la clave: se dice, y al corregirlo la buena sigue sirviendo", async () => {
  const f = await cargar();
  for (let intento = 0; intento < 10; intento++) {
    assert.deepEqual(await f.habilitar("panadería ana"), { ok: false, mensaje: "El usuario solo lleva letras, números y guion bajo (3 a 30)." });
  }
  assert.deepEqual(f.pasos, []);
  assert.equal((await f.habilitar("@ana")).ok, true);
});
