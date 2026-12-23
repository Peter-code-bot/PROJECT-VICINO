import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { MENSAJE_SIN_CONFIRMAR } from "../whatsapp/presentacion";

type Graph = typeof import("./graph");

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

test("un identificador que no son digitos no llega a la direccion de Meta", async () => {
  const g = await cargar();
  const m = meta();
  assert.equal((await g.clienteDePagina(m.cliente, "../me")).ok, false);
  assert.equal((await g.enviarTextoDeRed(m.cliente, { ...envio, paginaId: "1/../2" })).ok, false);
  assert.equal((await g.leerPerfilDeRed(m.cliente, { ...envio, contactoId: "me" })).ok, false);
  assert.equal(m.llamadas.length, 0);
});
