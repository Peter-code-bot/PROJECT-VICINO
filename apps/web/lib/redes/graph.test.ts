import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import {
  CODIGO_CUENTA_PERSONAL,
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_MENSAJES_APAGADOS,
  MENSAJE_SIN_CONFIRMAR,
} from "../whatsapp/presentacion";

type Graph = typeof import("./graph");
type Cofre = typeof import("./cofre");

const PAGINA = "100200300400500";
const IG = "17841400000000001";
const CONTACTO = "8000000000000001";
const MID = "aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlE";
const TOKEN_PAGINA = "EAAtokendelapagina0123456789";

interface Llamada {
  url: string;
  metodo: string | undefined;
  bearer: string | null;
  cuerpo: unknown;
}

const cargar = () => cargarReal<Graph>("lib/redes/graph.ts");

/** Contesta lo que se le da, en orden, y apunta que se le pidio. Un Error es un corte de red. */
function meta(...respuestas: Array<{ status?: number; json?: unknown } | Error>) {
  const llamadas: Llamada[] = [];
  const fetchFalso: typeof fetch = async (entrada, init) => {
    llamadas.push({
      url: String(entrada),
      metodo: init?.method,
      bearer: new Headers(init?.headers).get("authorization"),
      cuerpo: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const r = respuestas.shift();
    if (!r) throw new Error("llamada de mas a Meta");
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { llamadas, cliente: { token: "TOKEN-DEL-SISTEMA", version: "v27.0", baseUrl: "https://graph.test", fetch: fetchFalso } };
}

const errorDeMeta = (code: number, error_subcode?: number, message = `(#${code}) sintetico`) => ({
  error: { message, type: "OAuthException", code, error_subcode, fbtrace_id: "SINTETICO" },
});
const envio = { red: "instagram", paginaId: PAGINA, contactoId: CONTACTO, texto: "Hola" } as const;

test("para hablar como la pagina se pide su token con el del sistema", async () => {
  const g = await cargar();
  const m = meta({ json: { access_token: TOKEN_PAGINA, id: PAGINA } });
  const r = await g.clienteDePagina(m.cliente, PAGINA);
  assert.ok(r.ok);
  assert.equal(r.cliente.token, TOKEN_PAGINA);
  assert.deepEqual(m.llamadas, [
    { url: `https://graph.test/v27.0/${PAGINA}?fields=access_token`, metodo: "GET", bearer: "Bearer TOKEN-DEL-SISTEMA", cuerpo: undefined },
  ]);
});

test("sin token de pagina: dice por que, y sin respuesta no hay codigo", async () => {
  const g = await cargar();
  const sinPermiso = await g.clienteDePagina(meta({ status: 400, json: errorDeMeta(190) }).cliente, PAGINA);
  assert.deepEqual(sinPermiso.ok ? null : sinPermiso.codigo, 190);
  const sinRed = await g.clienteDePagina(meta(new TypeError("fetch failed")).cliente, PAGINA);
  assert.deepEqual(sinRed.ok ? "" : [sinRed.codigo, sinRed.detalle], [null, "sin respuesta de la red"]);
  // Meta omite access_token si el usuario del sistema no tiene asignada la pagina.
  const sinCampo = await g.clienteDePagina(meta({ json: { id: PAGINA } }).cliente, PAGINA);
  assert.equal(sinCampo.ok, false);
});

test("Instagram y Messenger se mandan por la pagina, cada uno con su forma", async () => {
  const g = await cargar();
  const ig = meta({ json: { recipient_id: CONTACTO, message_id: MID } });
  assert.deepEqual(await g.enviarTextoDeRed(ig.cliente, envio), { ok: true, mid: MID });
  assert.equal(ig.llamadas[0]?.url, `https://graph.test/v27.0/${PAGINA}/messages`);
  assert.equal(ig.llamadas[0]?.metodo, "POST");
  assert.deepEqual(ig.llamadas[0]?.cuerpo, { recipient: { id: CONTACTO }, message: { text: "Hola" } });

  const ms = meta({ json: { recipient_id: CONTACTO, message_id: "m_AbC-123" } });
  assert.deepEqual(await g.enviarTextoDeRed(ms.cliente, { ...envio, red: "messenger" }), { ok: true, mid: "m_AbC-123" });
  assert.deepEqual(ms.llamadas[0]?.cuerpo, { recipient: { id: CONTACTO }, messaging_type: "RESPONSE", message: { text: "Hola" } });
});

test("un rechazo de Meta queda con el codigo que lo explica y una frase para la persona", async () => {
  const g = await cargar();
  // 10 es a la vez «sin permiso» y «ventana cerrada»: lo separa el subcodigo.
  const ventana = await g.enviarTextoDeRed(meta({ status: 400, json: errorDeMeta(10, 2534022) }).cliente, envio);
  assert.ok(!ventana.ok);
  assert.equal(ventana.codigo, 2534022);
  assert.match(ventana.mensajeUsuario, /24 horas/);
  assert.equal(ventana.sinConfirmar, false);

  const permiso = await g.enviarTextoDeRed(meta({ status: 403, json: errorDeMeta(10, 99) }).cliente, envio);
  assert.deepEqual(permiso.ok ? null : [permiso.codigo, permiso.sinConfirmar], [10, false]);
});

test("si no se sabe si salio, queda sin confirmar: sin red, 5xx de Meta o un 200 sin identificador", async () => {
  const g = await cargar();
  for (const [caso, respuesta] of [
    ["sin red", new TypeError("fetch failed")],
    ["5xx sin causa", { status: 502, json: {} }],
    ["5xx con codigo interno", { status: 500, json: errorDeMeta(2) }],
    ["200 sin id", { json: { recipient_id: CONTACTO } }],
  ] as const) {
    const r = await g.enviarTextoDeRed(meta(respuesta).cliente, envio);
    assert.ok(!r.ok, caso);
    assert.equal(r.sinConfirmar, true, caso);
    assert.equal(r.mensajeUsuario, MENSAJE_SIN_CONFIRMAR, caso);
  }
  // Un 5xx que si explica el rechazo es un rechazo.
  const r = await g.enviarTextoDeRed(meta({ status: 500, json: errorDeMeta(551) }).cliente, envio);
  assert.equal(r.ok ? null : r.sinConfirmar, false);
});

test("el detalle que va a la base y a Sentry sale sin tokens y sin el id de la persona", async () => {
  const g = await cargar();
  const mensaje = `Malformed access token ${TOKEN_PAGINA} for ${CONTACTO}`;
  const r = await g.enviarTextoDeRed({ ...meta({ status: 400, json: errorDeMeta(190, undefined, mensaje) }).cliente, token: TOKEN_PAGINA }, envio);
  assert.ok(!r.ok);
  assert.ok(!r.detalle.includes(TOKEN_PAGINA) && !r.detalle.includes(CONTACTO), r.detalle);
  assert.match(r.detalle, /HTTP 400.*fbtrace SINTETICO/);
});

test("la marca de visto va sola, sin mensaje", async () => {
  const g = await cargar();
  const m = meta({ json: { recipient_id: CONTACTO } }, { status: 400, json: errorDeMeta(100) });
  assert.deepEqual(await g.marcarVistoEnRed(m.cliente, envio), { ok: true });
  assert.deepEqual(m.llamadas[0]?.cuerpo, { recipient: { id: CONTACTO }, sender_action: "mark_seen" });
  assert.deepEqual((await g.marcarVistoEnRed(m.cliente, envio)).ok, false);
});

test("el nombre: Instagram da nombre y usuario; Messenger, nombre y apellido", async () => {
  const g = await cargar();
  const ig = meta({ json: { name: "Ana López", username: "ana.lopez", id: CONTACTO } });
  assert.deepEqual(await g.leerPerfilDeRed(ig.cliente, envio), { ok: true, nombre: "Ana López", usuario: "ana.lopez" });
  assert.equal(ig.llamadas[0]?.url, `https://graph.test/v27.0/${CONTACTO}?fields=name,username`);

  const ms = meta({ json: { first_name: "Ana", last_name: "López", id: CONTACTO } });
  assert.deepEqual(await g.leerPerfilDeRed(ms.cliente, { ...envio, red: "messenger" }), { ok: true, nombre: "Ana López", usuario: null });
  assert.equal(ms.llamadas[0]?.url, `https://graph.test/v27.0/${CONTACTO}?fields=first_name,last_name`);

  assert.deepEqual(await g.leerPerfilDeRed(meta({ json: { id: CONTACTO } }).cliente, envio), { ok: true, nombre: null, usuario: null });
});

test("al conectar se lee la pagina y su Instagram; el usuario de Instagram es opcional", async () => {
  const g = await cargar();
  const pagina = { id: PAGINA, name: "Panadería Ana", access_token: TOKEN_PAGINA };
  const con = meta({ json: { ...pagina, instagram_business_account: { id: IG } } }, { json: { username: "panaderia.ana" } });
  const r = await g.leerPagina(con.cliente, PAGINA);
  assert.ok(r.ok);
  assert.deepEqual(r.pagina, { nombre: "Panadería Ana", instagram: { id: IG, usuario: "panaderia.ana" } });
  assert.equal(r.cliente.token, TOKEN_PAGINA);
  assert.equal(con.llamadas[1]?.bearer, `Bearer ${TOKEN_PAGINA}`);

  // Sin permiso para leer el usuario, la cuenta se conecta igual.
  const sinUsuario = await g.leerPagina(meta({ json: { ...pagina, instagram_business_account: { id: IG } } }, { status: 400, json: errorDeMeta(10) }).cliente, PAGINA);
  assert.deepEqual(sinUsuario.ok && sinUsuario.pagina.instagram, { id: IG, usuario: null });

  const sola = await g.leerPagina(meta({ json: pagina }).cliente, PAGINA);
  assert.equal(sola.ok && sola.pagina.instagram, null);

  const ajena = await g.leerPagina(meta({ status: 400, json: errorDeMeta(100) }).cliente, PAGINA);
  assert.equal(ajena.ok ? null : ajena.codigo, 100);
});

test("suscribir la pagina pide los avisos que usa la bandeja; quitarla los corta", async () => {
  const g = await cargar();
  const m = meta({ json: { success: true } }, { json: { success: true } }, { json: { success: false } });
  assert.deepEqual(await g.suscribirPagina(m.cliente, PAGINA), { ok: true });
  assert.equal(m.llamadas[0]?.url, `https://graph.test/v27.0/${PAGINA}/subscribed_apps`);
  assert.deepEqual(m.llamadas[0]?.cuerpo, {
    subscribed_fields: "messages,message_echoes,message_deliveries,message_reads,message_edits,messaging_postbacks",
  });
  assert.deepEqual(await g.quitarSuscripcion(m.cliente, PAGINA), { ok: true });
  assert.equal(m.llamadas[1]?.metodo, "DELETE");
  assert.equal((await g.suscribirPagina(m.cliente, PAGINA)).ok, false, "un 200 que dice success:false no es un si");
});

test("los avisos estan si nuestra app los recibe todos, sin contar las otras de la pagina", async () => {
  const g = await cargar();
  const APP = "100000000000001";
  const TODOS = ["messages", "message_echoes", "message_deliveries", "message_reads", "message_edits", "messaging_postbacks"];
  const otra = { id: "900000000000009", subscribed_fields: TODOS };
  for (const [caso, data, todos] of [
    ["todos, y otra app", [otra, { id: APP, subscribed_fields: ["feed", ...TODOS] }], true],
    ["solo otra app", [otra], false],
    ["falta uno", [{ id: APP, subscribed_fields: TODOS.slice(1) }], false],
    ["no dice cuales", [{ id: APP }], false],
    ["ninguna", [], false],
    ["una vacia", [null], false],
  ] as const) {
    const m = meta({ json: { data } });
    assert.deepEqual(await g.estanSusAvisos(m.cliente, PAGINA, APP), { ok: true, todos }, caso);
    assert.deepEqual([m.llamadas[0]?.metodo, m.llamadas[0]?.url], ["GET", `https://graph.test/v27.0/${PAGINA}/subscribed_apps?limit=100`]);
  }
  const fallo = await g.estanSusAvisos(meta({ status: 403, json: errorDeMeta(200) }).cliente, PAGINA, APP);
  assert.equal(fallo.ok ? null : fallo.codigo, 200);
  // Sin la lista no se sabe: ni que esten ni que falten.
  for (const json of [{ data: { id: APP, subscribed_fields: TODOS } }, { data: null }, {}]) {
    const r = await g.estanSusAvisos(meta({ json }).cliente, PAGINA, APP);
    assert.deepEqual(r.ok ? r : [r.codigo, r.status], [null, undefined], JSON.stringify(json));
  }
});

test("un identificador que no son digitos no llega a la direccion de Meta", async () => {
  const g = await cargar();
  const m = meta();
  assert.equal((await g.clienteDePagina(m.cliente, "../me")).ok, false);
  assert.equal((await g.enviarTextoDeRed(m.cliente, { ...envio, paginaId: "1/../2" })).ok, false);
  assert.equal((await g.leerPerfilDeRed(m.cliente, { ...envio, contactoId: "me" })).ok, false);
  assert.equal((await g.estanSusAvisos(m.cliente, "me", "100000000000001")).ok, false);
  const t = await deUnaTienda();
  for (const id of ["me", "1/../2", "", "600000000000006?x=1"]) {
    assert.equal((await g.suscribirWhatsApp(t.cliente, id)).ok, false);
    assert.equal((await g.quitarAvisosDeWhatsApp(t.cliente, id)).ok, false);
    assert.equal((await g.estanSusAvisosDeWhatsApp(t.cliente, id, "100000000000001")).ok, false);
    assert.equal((await g.sigueEnLaNube(t.cliente, id)).ok, false);
  }
  assert.equal(m.llamadas.length + t.llamadas.length, 0);
});

/** De mentira y hechas al correr la prueba, con la forma de las de Meta. */
const nuevaLlave = () => `EAAfalsa${randomBytes(24).toString("hex")}`;
const LLAVE = nuevaLlave();
const TOKEN_DE_SU_PAGINA = nuevaLlave();
const APP_SECRET = randomBytes(16).toString("hex");

/** Meta, con el cliente de una tienda. */
async function deUnaTienda(...respuestas: Parameters<typeof meta>) {
  const { Llave, pruebaDelAppSecret } = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const m = meta(...respuestas);
  const visto = { rechazos: 0 };
  const prueba = (de: InstanceType<Cofre["Llave"]>) => pruebaDelAppSecret(de, APP_SECRET);
  const cliente = {
    ...m.cliente,
    token: new Llave(LLAVE),
    tienda: { prueba, rechazada: async () => (visto.rechazos++, CODIGO_HAY_QUE_RECONECTAR) },
  };
  return { cliente, llamadas: m.llamadas, visto, pruebaDe: (valor: string) => prueba(new Llave(valor)) };
}

const RECHAZADA = { status: 401, json: errorDeMeta(190, 463) };
const DA_SU_TOKEN = { json: { access_token: TOKEN_DE_SU_PAGINA, id: PAGINA } };

test("con la llave de una tienda se pide el token de su pagina, y cada uno va con su propia prueba", async () => {
  const g = await cargar();
  const t = await deUnaTienda(DA_SU_TOKEN, { json: { recipient_id: CONTACTO, message_id: MID } });
  const pagina = await g.clienteDePagina(t.cliente, PAGINA);
  assert.ok(pagina.ok);
  assert.deepEqual(await g.enviarTextoDeRed(pagina.cliente, envio), { ok: true, mid: MID });
  assert.deepEqual(t.llamadas.map(({ url, metodo, bearer }) => [metodo, url, bearer]), [
    ["GET", `https://graph.test/v27.0/${PAGINA}?fields=access_token&appsecret_proof=${t.pruebaDe(LLAVE)}`, `Bearer ${LLAVE}`],
    ["POST", `https://graph.test/v27.0/${PAGINA}/messages?appsecret_proof=${t.pruebaDe(TOKEN_DE_SU_PAGINA)}`, `Bearer ${TOKEN_DE_SU_PAGINA}`],
  ]);
  assert.notEqual(t.pruebaDe(LLAVE), t.pruebaDe(TOKEN_DE_SU_PAGINA));
  assert.ok(!JSON.stringify(pagina).includes(TOKEN_DE_SU_PAGINA), "el token de la pagina tampoco se imprime");
});

test("si Meta rechaza dos veces la llave de la tienda, o el token de su pagina, hay que volver a conectar", async () => {
  const g = await cargar();
  const alPedirElToken = await deUnaTienda(RECHAZADA, RECHAZADA);
  const sinPagina = await g.clienteDePagina(alPedirElToken.cliente, PAGINA);
  assert.deepEqual([sinPagina.ok ? null : sinPagina.codigo, alPedirElToken.llamadas.length, alPedirElToken.visto.rechazos], [CODIGO_HAY_QUE_RECONECTAR, 2, 1]);

  const alMandar = await deUnaTienda(DA_SU_TOKEN, RECHAZADA, RECHAZADA);
  const pagina = await g.clienteDePagina(alMandar.cliente, PAGINA);
  assert.ok(pagina.ok);
  const r = await g.enviarTextoDeRed(pagina.cliente, envio);
  assert.ok(!r.ok);
  assert.deepEqual([r.codigo, r.sinConfirmar, alMandar.visto.rechazos], [CODIGO_HAY_QUE_RECONECTAR, false, 1]);
  assert.equal(r.mensajeUsuario, "Tu Instagram dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.");
});

test("un 190 suelto, un 5xx o quedarse sin respuesta no dan por perdida la llave de la tienda", async () => {
  const g = await cargar();
  const suelto = await deUnaTienda(RECHAZADA, DA_SU_TOKEN, RECHAZADA, { json: { message_id: MID } });
  const pagina = await g.clienteDePagina(suelto.cliente, PAGINA);
  assert.ok(pagina.ok);
  assert.deepEqual(await g.enviarTextoDeRed(pagina.cliente, envio), { ok: true, mid: MID });
  assert.deepEqual([suelto.llamadas.length, suelto.visto.rechazos], [4, 0]);

  const casos = [
    [{ status: 503, json: errorDeMeta(190) }, CODIGO_LLAVE_EN_DUDA, false],
    [{ status: 500, json: errorDeMeta(2) }, 2, true],
    [Object.assign(new Error("x"), { name: "TimeoutError" }), null, true],
  ] as const;
  for (const [respuesta, codigo, sinConfirmar] of casos) {
    const t = await deUnaTienda(respuesta);
    const r = await g.enviarTextoDeRed(t.cliente, envio);
    assert.ok(!r.ok);
    assert.deepEqual([t.llamadas.length, r.codigo, r.sinConfirmar, t.visto.rechazos], [1, codigo, sinConfirmar, 0]);
  }
});

test("a un Instagram que conecto el vendedor se le habla con su llave; a los demas, con el token de su pagina", async () => {
  const g = await cargar();
  const suya = await deUnaTienda({ json: { recipient_id: CONTACTO, message_id: MID } });
  const directo = await g.clienteDeCuenta(suya.cliente, { red: "instagram", paginaId: IG });
  assert.ok(directo.ok);
  assert.deepEqual(await g.enviarTextoDeRed(directo.cliente, { ...envio, paginaId: IG }), { ok: true, mid: MID });
  assert.deepEqual(suya.llamadas, [
    { metodo: "POST", url: `https://graph.test/v27.0/${IG}/messages?appsecret_proof=${suya.pruebaDe(LLAVE)}`, bearer: `Bearer ${LLAVE}`, cuerpo: { recipient: { id: CONTACTO }, message: { text: "Hola" } } },
  ]);

  const deMessenger = await deUnaTienda(DA_SU_TOKEN);
  const pagina = await g.clienteDeCuenta(deMessenger.cliente, { red: "messenger", paginaId: PAGINA });
  assert.ok(pagina.ok);
  assert.deepEqual([deMessenger.llamadas.length, String(pagina.cliente.token)], [1, "[llave]"]);
  for (const red of ["instagram", "messenger"] as const) {
    const delEquipo = meta({ json: { access_token: TOKEN_PAGINA, id: PAGINA } });
    const r = await g.clienteDeCuenta(delEquipo.cliente, { red, paginaId: PAGINA });
    assert.ok(r.ok);
    assert.equal(r.cliente.token, TOKEN_PAGINA, red);
    assert.deepEqual(delEquipo.llamadas.map(({ url }) => url), [`https://graph.test/v27.0/${PAGINA}?fields=access_token`]);
  }
});

test("los avisos de un Instagram sin pagina se prenden en su cuenta, con los que existen ahi; quitarlos va por el mismo sitio", async () => {
  const g = await cargar();
  const t = await deUnaTienda({ json: { success: true } }, { json: { success: true } }, { json: { success: false } });
  assert.deepEqual(await g.suscribirInstagram(t.cliente, IG), { ok: true });
  assert.deepEqual(await g.quitarSuscripcion(t.cliente, IG), { ok: true });
  const direccion = `https://graph.test/v27.0/${IG}/subscribed_apps?appsecret_proof=${t.pruebaDe(LLAVE)}`;
  assert.deepEqual(t.llamadas, [
    { metodo: "POST", url: direccion, bearer: `Bearer ${LLAVE}`, cuerpo: { subscribed_fields: "messages,messaging_postbacks,messaging_seen" } },
    { metodo: "DELETE", url: direccion, bearer: `Bearer ${LLAVE}`, cuerpo: undefined },
  ]);
  assert.equal((await g.suscribirInstagram(t.cliente, IG)).ok, false, "un 200 que dice success:false no es un si");
  assert.equal((await g.suscribirInstagram(t.cliente, "me")).ok, false);
  assert.equal(t.llamadas.length, 3);
});

const WABA = "600000000000006";
const NUMERO = "400000000000004";
const NUESTRA = "100000000000001";
/** Como sale una app en la lista de una cuenta de WhatsApp: en una pagina su id va suelto. */
const appDeWhatsApp = (id: string) => ({ whatsapp_business_api_data: { id, name: "Una app", link: "https://app.test/" } });

test("los avisos de WhatsApp se prenden en su cuenta, sin decir cuales; quitarlos va por el mismo sitio", async () => {
  const g = await cargar();
  const t = await deUnaTienda({ json: { success: true } }, { json: { success: true } }, { json: { success: false } }, { json: {} });
  assert.deepEqual(await g.suscribirWhatsApp(t.cliente, WABA), { ok: true });
  assert.deepEqual(await g.quitarAvisosDeWhatsApp(t.cliente, WABA), { ok: true });
  const direccion = `https://graph.test/v27.0/${WABA}/subscribed_apps?appsecret_proof=${t.pruebaDe(LLAVE)}`;
  assert.deepEqual(t.llamadas, [
    { metodo: "POST", url: direccion, bearer: `Bearer ${LLAVE}`, cuerpo: undefined },
    { metodo: "DELETE", url: direccion, bearer: `Bearer ${LLAVE}`, cuerpo: undefined },
  ]);
  for (const caso of ["success:false", "sin success"]) assert.equal((await g.suscribirWhatsApp(t.cliente, WABA)).ok, false, `un 200 con ${caso} no es un si`);
});

test("los avisos de WhatsApp estan si nuestra app sale en su cuenta, haya las que haya", async () => {
  const g = await cargar();
  for (const [caso, data, todos] of [
    ["la nuestra y otra", [appDeWhatsApp("900000000000009"), appDeWhatsApp(NUESTRA)], true],
    ["solo otra", [appDeWhatsApp("900000000000009")], false],
    ["ninguna", [], false],
    ["una vacia y una sin datos", [null, {}], false],
  ] as const) {
    const t = await deUnaTienda({ json: { data } });
    assert.deepEqual(await g.estanSusAvisosDeWhatsApp(t.cliente, WABA, NUESTRA), { ok: true, todos }, caso);
    assert.deepEqual([t.llamadas[0]?.metodo, t.llamadas[0]?.url], ["GET", `https://graph.test/v27.0/${WABA}/subscribed_apps?appsecret_proof=${t.pruebaDe(LLAVE)}`]);
  }
  // Sin la lista no se sabe: ni que esten ni que falten.
  for (const json of [{ data: appDeWhatsApp(NUESTRA) }, { data: null }, {}, { success: true }]) {
    const r = await g.estanSusAvisosDeWhatsApp((await deUnaTienda({ json })).cliente, WABA, NUESTRA);
    assert.deepEqual(r.ok ? r : [r.codigo, r.status], [null, undefined], JSON.stringify(json));
  }
});

test("un numero sigue en la nube solo si Meta lo dice asi; si no dice nada, no se sabe", async () => {
  const g = await cargar();
  for (const [platform_type, sigue] of [["CLOUD_API", true], ["NOT_APPLICABLE", false], ["ON_PREMISE", false]] as const) {
    const t = await deUnaTienda({ json: { platform_type, id: NUMERO } });
    assert.deepEqual(await g.sigueEnLaNube(t.cliente, NUMERO), { ok: true, sigue });
    assert.deepEqual(t.llamadas.map(({ metodo, url }) => [metodo, url]), [["GET", `https://graph.test/v27.0/${NUMERO}?fields=platform_type&appsecret_proof=${t.pruebaDe(LLAVE)}`]]);
  }
  for (const json of [{ id: NUMERO }, { platform_type: null }, { platform_type: "" }, { platform_type: 1 }, {}]) {
    const r = await g.sigueEnLaNube((await deUnaTienda({ json })).cliente, NUMERO);
    assert.deepEqual(r.ok ? r : [r.codigo, r.status], [null, undefined], JSON.stringify(json));
  }
});

test("en WhatsApp, un rechazo de Meta sale con su codigo; y la llave se da por perdida al prender o al revisar, pero no al quitar", async () => {
  const g = await cargar();
  for (const [que, pedir, alRechazarla] of [
    ["prender", (c: Parameters<Graph["suscribirWhatsApp"]>[0]) => g.suscribirWhatsApp(c, WABA), [CODIGO_HAY_QUE_RECONECTAR, 1]],
    ["si estan", (c: Parameters<Graph["suscribirWhatsApp"]>[0]) => g.estanSusAvisosDeWhatsApp(c, WABA, NUESTRA), [CODIGO_HAY_QUE_RECONECTAR, 1]],
    ["si sigue", (c: Parameters<Graph["suscribirWhatsApp"]>[0]) => g.sigueEnLaNube(c, NUMERO), [CODIGO_HAY_QUE_RECONECTAR, 1]],
    ["quitar", (c: Parameters<Graph["suscribirWhatsApp"]>[0]) => g.quitarAvisosDeWhatsApp(c, WABA), [CODIGO_LLAVE_EN_DUDA, 0]],
  ] as const) {
    const sinPermiso = await pedir((await deUnaTienda({ status: 403, json: errorDeMeta(200) })).cliente);
    assert.equal(sinPermiso.ok ? null : sinPermiso.codigo, 200, que);
    const t = await deUnaTienda(RECHAZADA, RECHAZADA);
    const rechazada = await pedir(t.cliente);
    assert.deepEqual([rechazada.ok ? null : rechazada.codigo, t.visto.rechazos], [...alRechazarla], que);
  }
});

test("para saber si Instagram deja leer los mensajes se pide una sola conversacion, y no se guarda nada de ella", async () => {
  const g = await cargar();
  const t = await deUnaTienda({ json: { data: [{ id: "conversacion_de_alguien" }] } }, { json: { data: [] } }, { status: 400, json: errorDeMeta(100) });
  assert.deepEqual(await g.dejaLeerSusMensajes(t.cliente, IG), { ok: true });
  assert.deepEqual([t.llamadas[0]?.metodo, t.llamadas[0]?.url], ["GET", `https://graph.test/v27.0/${IG}/conversations?platform=instagram&fields=id&limit=1&appsecret_proof=${t.pruebaDe(LLAVE)}`]);
  assert.deepEqual(await g.dejaLeerSusMensajes(t.cliente, IG), { ok: true }, "sin conversaciones todavia");
  const no = await g.dejaLeerSusMensajes(t.cliente, IG);
  assert.equal(no.ok ? null : no.codigo, 100);
  assert.equal((await g.dejaLeerSusMensajes(t.cliente, "me")).ok, false);
  assert.equal(t.llamadas.length, 3);

  // Un 200 que no trae la lista no contesta la pregunta.
  for (const json of [{}, null, { data: null }, { data: { id: "1" } }, { success: true }, "<html>"]) {
    const rara = await g.dejaLeerSusMensajes((await deUnaTienda({ json })).cliente, IG);
    assert.deepEqual([rara.ok, rara.ok ? 0 : rara.codigo], [false, null], JSON.stringify(json));
  }

  // Que Meta rechace la llave en esta pregunta no basta para tirarla.
  const rechazada = { status: 401, json: errorDeMeta(190) };
  const dudosa = await deUnaTienda(rechazada, rechazada);
  const r = await g.dejaLeerSusMensajes(dudosa.cliente, IG);
  assert.deepEqual([r.ok ? null : r.codigo, dudosa.visto.rechazos], [CODIGO_LLAVE_EN_DUDA, 0]);
});

test("en un Instagram sin pagina, que Meta rechace la llave al pedir el visto o el nombre no la da por perdida; al contestar, si", async () => {
  const g = await cargar();
  for (const red of ["instagram", "messenger"] as const) {
    const destino = { red, paginaId: red === "instagram" ? IG : PAGINA, contactoId: CONTACTO };
    const alMargen = red === "instagram" ? [CODIGO_LLAVE_EN_DUDA, 0] : [CODIGO_HAY_QUE_RECONECTAR, 1];
    for (const [que, pedir, esperado] of [
      ["el visto", g.marcarVistoEnRed, alMargen],
      ["el nombre", g.leerPerfilDeRed, alMargen],
      ["el mensaje", (c: Parameters<Graph["enviarTextoDeRed"]>[0]) => g.enviarTextoDeRed(c, { ...destino, texto: "Hola" }), [CODIGO_HAY_QUE_RECONECTAR, 1]],
    ] as const) {
      const t = await deUnaTienda(RECHAZADA, RECHAZADA);
      const r = await pedir(t.cliente, destino);
      assert.ok(!r.ok);
      assert.deepEqual([r.codigo, t.visto.rechazos, t.llamadas.length], [...esperado, 2], `${red}: ${que}`);
    }
  }
});

test("en el Instagram de una tienda, los mensajes apagados y la cuenta personal tienen su codigo; en los demas sigue el de Meta", async () => {
  const g = await cargar();
  for (const [codigo, subcodigo, texto, propio, dice] of [
    [200, undefined, "(#200) The account owner has disabled access to Instagram Direct Messaging Outside of Instagram App.", CODIGO_MENSAJES_APAGADOS, /tiene apagado el acceso a mensajes/],
    [200, 2534041, "(#200) otras palabras", CODIGO_MENSAJES_APAGADOS, /tiene apagado el acceso a mensajes/],
    [10, undefined, "(#10) Access is denied because the instagram account type is not business or creator.", CODIGO_CUENTA_PERSONAL, /es personal/],
  ] as const) {
    const respuesta = { status: 403, json: errorDeMeta(codigo, subcodigo, texto) };
    const numero = subcodigo ?? codigo;
    const t = await deUnaTienda(respuesta);
    const suya = await g.enviarTextoDeRed(t.cliente, { ...envio, paginaId: IG });
    assert.ok(!suya.ok);
    assert.deepEqual([suya.codigo, suya.sinConfirmar, t.visto.rechazos, t.llamadas.length], [propio, false, 0, 1]);
    assert.match(suya.mensajeUsuario, dice);

    const delEquipo = await g.enviarTextoDeRed(meta(respuesta).cliente, envio);
    assert.ok(!delEquipo.ok);
    assert.deepEqual([delEquipo.codigo, delEquipo.mensajeUsuario], [numero, "VICINO no tiene permiso para contestar en tu cuenta de Instagram. Avisa al equipo de VICINO."]);

    // En su Messenger esas palabras no dicen nada de la cuenta: es el numero que mande Meta.
    for (const pedir of [
      (c: Parameters<Graph["enviarTextoDeRed"]>[0]) => g.enviarTextoDeRed(c, { ...envio, red: "messenger" }),
      (c: Parameters<Graph["marcarVistoEnRed"]>[0]) => g.marcarVistoEnRed(c, { ...envio, red: "messenger" }),
      (c: Parameters<Graph["leerPerfilDeRed"]>[0]) => g.leerPerfilDeRed(c, { ...envio, red: "messenger" }),
      (c: Parameters<Graph["suscribirPagina"]>[0]) => g.suscribirPagina(c, PAGINA),
      (c: Parameters<Graph["estanSusAvisos"]>[0]) => g.estanSusAvisos(c, PAGINA, "1"),
      (c: Parameters<Graph["clienteDePagina"]>[0]) => g.clienteDePagina(c, PAGINA),
    ]) {
      const r = await pedir((await deUnaTienda(respuesta)).cliente);
      assert.equal(r.ok ? null : r.codigo, numero, String(pedir));
    }
  }
});

test("el detalle sale sin la llave de la tienda ni el token de su pagina, tambien cortados", async () => {
  const g = await cargar();
  for (const valor of [LLAVE, TOKEN_DE_SU_PAGINA]) {
    const malo = { status: 400, json: errorDeMeta(100, undefined, `Invalid ${valor.slice(9, 33)} for ${CONTACTO}`) };
    const t = valor === LLAVE ? await deUnaTienda(malo) : await deUnaTienda(DA_SU_TOKEN, malo);
    const pagina = await g.clienteDePagina(t.cliente, PAGINA);
    const r = pagina.ok ? await g.enviarTextoDeRed(pagina.cliente, envio) : pagina;
    assert.ok(!r.ok);
    assert.match(r.detalle, valor === LLAVE ? /^HTTP 400: Invalid \[token\] for \d+/ : /^HTTP 400: Invalid \[token\] for \[persona\]/);
  }
});
