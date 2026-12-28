/**
 * Los nucleos del chat (lib/chat/nucleos) con supabase-js de verdad y un fetch
 * falso, ruteado por url.pathname como en lista-core.test.ts y
 * cargar-chat.test.ts. Nada sale a la red.
 *
 * marcar-leido.ts se carga con cargarReal para cambiar Sentry por un espia; los
 * demas nucleos se importan tal cual.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { sendMessageSchema } from "@vicino/shared";
import type { Database } from "@/types/database.types";
import { buscarElementos, cargarReal, sentryEspia } from "../../pruebas/cargar-real";
import { crearSupabaseFalso } from "../../pruebas/supabase-falso";
import { enviarMensaje, prevalidarTexto, type EntradaEnviar } from "./enviar";
import { ocultarChat } from "./ocultar";
import { mensajesAnteriores } from "./anteriores";
import { contarNoLeidos } from "./no-leidos";

const A = "00000000-0000-4000-8000-00000000000a"; // la cuenta del contexto
const B = "00000000-0000-4000-8000-00000000000b"; // la otra persona del chat
const C = "00000000-0000-4000-8000-00000000000c"; // ajena al chat
const CHAT = "10000000-0000-4000-8000-000000000001";
const OTRO_CHAT = "10000000-0000-4000-8000-000000000002";
const MENSAJE = "30000000-0000-4000-8000-000000000001";
const CURSOR = "2026-12-01T00:00:00Z";
const BORRADO = "2026-09-01T00:00:00Z"; // el borrado del lado de A
const BORRADO_AJENO = "2026-10-01T00:00:00Z"; // el del otro lado

/** El select de mensajes tal como viaja: postgrest-js le quita los espacios. */
const COLUMNAS_MENSAJES =
  "id,chat_id,autor_id,texto,attachments,created_at,leido_por_comprador,leido_por_vendedor," +
  "message_type,intent_status,publicacion_id,sale_confirmation_id";

interface Peticion {
  metodo: string;
  url: URL;
  cuerpo: unknown;
}

/** supabase-js real: cada peticion queda en `peticiones` y la contesta `responder`. */
function clienteFalso(
  responder: (url: URL, metodo: string) => Response | Promise<Response>,
  peticiones: Peticion[] = [],
): SupabaseClient<Database> {
  const transporte: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : entrada);
    const metodo = init?.method ?? "GET";
    const cuerpo: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    peticiones.push({ metodo, url, cuerpo });
    return responder(url, metodo);
  };
  return createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica", {
    accessToken: async () => "token-sintetico",
    global: { fetch: transporte },
  });
}

function rutas(peticiones: Peticion[]): string[] {
  return peticiones.map(({ metodo, url }) => `${metodo} ${url.pathname}`);
}

/** Un error de PostgREST con la forma que manda el motor. */
function errorPostgrest(status: number, error: { code: string; message: string; details?: string; hint?: string }): Response {
  return Response.json({ details: null, hint: null, ...error }, { status });
}

function sinContenido(): Response {
  return new Response(null, { status: 204 });
}

function chatEntre(compradorId: string, vendedorId: string, borrados: { comprador?: string; vendedor?: string } = {}) {
  return {
    comprador_id: compradorId,
    vendedor_id: vendedorId,
    deleted_at_comprador: borrados.comprador ?? null,
    deleted_at_vendedor: borrados.vendedor ?? null,
  };
}

// --- enviar ---------------------------------------------------------------

function adjunto(path: string) {
  return { path, tipo: "image" as const };
}

function entrada(cambios: Partial<EntradaEnviar> = {}): EntradaEnviar {
  return { chatId: CHAT, texto: "hola", adjuntos: [], ...cambios };
}

/** Lo que contesta PostgREST al insert con `.select("id").single()`. */
function insertado(): Response {
  return Response.json({ id: MENSAJE }, { status: 201 });
}

test("enviar quita HTML", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => insertado(), peticiones);

  const resultado = await enviarMensaje({ supabase, userId: A }, entrada({ texto: "<b>hola</b>" }));

  assert.deepEqual(resultado, { success: true, data: { id: MENSAJE } });
  assert.deepEqual(rutas(peticiones), ["POST /rest/v1/messages"]);
  assert.deepEqual(peticiones[0]?.cuerpo, { chat_id: CHAT, autor_id: A, texto: "hola", attachments: [] });
  assert.deepEqual(prevalidarTexto("<b>hola</b>", []), { ok: true, texto: "hola" });
});

test("enviar guarda los saltos de renglon", async () => {
  const peticiones: Peticion[] = [];
  const lista = "Mesa $900\nSilla $300\n\nBanco $250";

  await enviarMensaje({ supabase: clienteFalso(() => insertado(), peticiones), userId: A }, entrada({ texto: lista }));

  assert.equal((peticiones[0]?.cuerpo as { texto?: string } | undefined)?.texto, lista);
});

test("enviar rechaza 2001 caracteres con «Mensaje inválido»", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => insertado(), peticiones);

  const resultado = await enviarMensaje({ supabase, userId: A }, entrada({ texto: "a".repeat(2001) }));

  assert.deepEqual(resultado, { error: "Mensaje inválido" });
  assert.deepEqual(peticiones, []);
  // El tope es 2000: ese todavia pasa.
  assert.deepEqual(prevalidarTexto("a".repeat(2000), []), { ok: true, texto: "a".repeat(2000) });
  assert.deepEqual(prevalidarTexto("a".repeat(2001), []), { ok: false });
});

test("enviar rechaza un adjunto fuera de <chat>/<userId>/ sin insertar", async () => {
  // Uno propio y uno ajeno: basta con uno fuera del prefijo.
  for (const ajeno of [`${CHAT}/${B}/foto.jpg`, `${OTRO_CHAT}/${A}/foto.jpg`]) {
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso(() => insertado(), peticiones);

    const resultado = await enviarMensaje(
      { supabase, userId: A },
      entrada({ adjuntos: [adjunto(`${CHAT}/${A}/foto.jpg`), adjunto(ajeno)] }),
    );

    assert.deepEqual(resultado, { error: "Adjunto inválido" });
    assert.deepEqual(peticiones, []);
  }
});

test("enviar inserta autor_id = ctx.userId", async () => {
  for (const userId of [A, B]) {
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso(() => insertado(), peticiones);
    const foto = adjunto(`${CHAT}/${userId}/foto.jpg`);

    const resultado = await enviarMensaje({ supabase, userId }, entrada({ adjuntos: [foto] }));

    assert.deepEqual(resultado, { success: true, data: { id: MENSAJE } });
    assert.deepEqual(rutas(peticiones), ["POST /rest/v1/messages"]);
    assert.deepEqual(peticiones[0]?.cuerpo, { chat_id: CHAT, autor_id: userId, texto: "hola", attachments: [foto] });
    assert.equal(peticiones[0]?.url.searchParams.get("select"), "id");
  }
});

test("enviar traduce 23514", async () => {
  const supabase = clienteFalso(() =>
    errorPostgrest(400, {
      code: "23514",
      message: 'new row for relation "messages" violates check constraint "messages_attachments_validos"',
    }),
  );

  const resultado = await enviarMensaje({ supabase, userId: A }, entrada({ adjuntos: [adjunto(`${CHAT}/${A}/foto.jpg`)] }));

  assert.deepEqual(resultado, { error: "El mensaje o sus fotos no son válidos" });
});

test("enviar en un chat ajeno: si la RLS rechaza el insert, devuelve el aviso generico", async () => {
  // GATE 0 (design.md, «Hallazgos de GATE 0»): el INSERT falla con un error de
  // Postgres, no con cero filas, y su texto no es para la persona.
  const rls = 'new row violates row-level security policy for table "messages"';
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => errorPostgrest(403, { code: "42501", message: rls }), peticiones);

  const resultado = await enviarMensaje({ supabase, userId: C }, entrada());

  assert.deepEqual(resultado, { error: "No se pudo enviar el mensaje. Intenta de nuevo." });
  assert.deepEqual(rutas(peticiones), ["POST /rest/v1/messages"]);
});

const CLAVE = "40000000-0000-4000-8000-000000000001";
const REPETIDA = { code: "23505", message: 'duplicate key value violates unique constraint "messages_autor_clave_idempotencia_unica"' };

test("enviar con clave la guarda en el mismo insert; una que no es uuid no viaja", async () => {
  for (const [clave, enLaFila] of [[CLAVE, { clave_idempotencia: CLAVE }], ["no-es-uuid", {}], [null, {}]] as const) {
    const peticiones: Peticion[] = [];
    const foto = adjunto(`${CHAT}/${A}/foto.jpg`);
    const resultado = await enviarMensaje({ supabase: clienteFalso(() => insertado(), peticiones), userId: A }, entrada({ clave, adjuntos: [foto] }));
    assert.deepEqual(resultado, { success: true, data: { id: MENSAJE } });
    assert.deepEqual(peticiones.map((p) => p.cuerpo), [{ chat_id: CHAT, autor_id: A, texto: "hola", attachments: [foto], ...enLaFila }]);
  }
});

test("enviar otra vez con la misma clave: la base dice que ya esta y se contesta con el que quedo guardado", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso((_url, metodo) => (metodo === "POST" ? errorPostgrest(409, REPETIDA) : Response.json([{ id: MENSAJE }])), peticiones);

  assert.deepEqual(await enviarMensaje({ supabase, userId: A }, entrada({ clave: CLAVE })), { success: true, data: { id: MENSAJE } });
  assert.deepEqual(rutas(peticiones), ["POST /rest/v1/messages", "GET /rest/v1/messages"]);
  // Solo entre los suyos, y en ese chat.
  assert.deepEqual(Object.fromEntries(peticiones[1]?.url.searchParams ?? []), {
    select: "id", autor_id: `eq.${A}`, chat_id: `eq.${CHAT}`, clave_idempotencia: `eq.${CLAVE}`,
  });
});

test("enviar: si la clave ya esta y no se encuentra cual es, no dice que salio", async () => {
  for (const lectura of [() => Response.json([]), () => errorPostgrest(500, { code: "XX000", message: "sintetico" })]) {
    const supabase = clienteFalso((_url, metodo) => (metodo === "POST" ? errorPostgrest(409, REPETIDA) : lectura()));
    assert.deepEqual(await enviarMensaje({ supabase, userId: A }, entrada({ clave: CLAVE })), { error: "No se pudo enviar el mensaje. Intenta de nuevo." });
  }
});

test("enviar: mientras la base no acepte la clave, el mensaje sale sin ella; un rechazo de la regla no se repite", async () => {
  const peticiones: Peticion[] = [];
  const sinPermiso = clienteFalso(() => (peticiones.length === 1
    ? errorPostgrest(403, { code: "42501", message: "permission denied for table messages" })
    : insertado()), peticiones);
  assert.deepEqual(await enviarMensaje({ supabase: sinPermiso, userId: A }, entrada({ clave: CLAVE })), { success: true, data: { id: MENSAJE } });
  assert.deepEqual(peticiones.map((p) => (p.cuerpo as { clave_idempotencia?: string }).clave_idempotencia), [CLAVE, undefined]);

  const otras: Peticion[] = [];
  const ajeno = clienteFalso(() => errorPostgrest(403, { code: "42501", message: 'new row violates row-level security policy for table "messages"' }), otras);
  assert.ok("error" in await enviarMensaje({ supabase: ajeno, userId: C }, entrada({ clave: CLAVE })));
  assert.equal(otras.length, 1);
});

test("enviar: un chatId que no es uuid lo rechaza el esquema Zod, sin insertar", async () => {
  // El texto pasa el prefiltro; solo sendMessageSchema puede frenarlo.
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => insertado(), peticiones);

  const resultado = await enviarMensaje({ supabase, userId: A }, entrada({ chatId: "no-es-un-uuid" }));

  // El texto que ve la persona es el primer rechazo del esquema, tal cual (enviar.ts).
  const analisis = sendMessageSchema.safeParse({ chat_id: "no-es-un-uuid", texto: "hola", attachments: [] });
  assert.equal(analisis.success, false, "el esquema rechaza el chatId");
  const esperado = analisis.error?.issues[0]?.message;
  assert.equal(typeof esperado, "string");
  assert.notEqual(esperado, "Mensaje inválido", "viene del esquema, no del prefiltro");
  assert.deepEqual(resultado, { error: esperado });
  assert.deepEqual(peticiones, []);
});

// --- marcar leido -----------------------------------------------------------

type MarcarLeido = typeof import("./marcar-leido");

/** marcar-leido.ts con Sentry cambiado por un espia; lo demas, de verdad. */
async function cargarMarcarLeido() {
  const sentry = sentryEspia();
  const modulo = await cargarReal<MarcarLeido>("lib/chat/nucleos/marcar-leido.ts", {
    stubs: { "@sentry/nextjs": sentry },
  });
  return { marcarLeido: modulo.marcarLeido, sentry };
}

test("marcarLeido: no participante 404 sin RPC", async () => {
  // Visible pero ajeno, y oculto por la RLS: maybeSingle() pide un arreglo y
  // PostgREST contesta solo las filas que la RLS deja ver.
  for (const filas of [[chatEntre(B, C)], []]) {
    const { marcarLeido, sentry } = await cargarMarcarLeido();
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso(
      (url) => (url.pathname.endsWith("/chats") ? Response.json(filas) : sinContenido()),
      peticiones,
    );

    const resultado = await marcarLeido({ supabase, userId: A }, CHAT);

    assert.deepEqual(resultado, { ok: false, status: 404 });
    assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats"]);
    assert.deepEqual(sentry.captureException.llamadas, []);
  }
});

test("marcarLeido: la RPC recibe p_user_id = ctx.userId", async () => {
  const { marcarLeido, sentry } = await cargarMarcarLeido();
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(
    (url) => (url.pathname.endsWith("/chats") ? Response.json([chatEntre(B, A)]) : sinContenido()),
    peticiones,
  );

  const resultado = await marcarLeido({ supabase, userId: A }, CHAT);

  assert.deepEqual(resultado, { ok: true, status: 200 });
  assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats", "POST /rest/v1/rpc/mark_messages_as_read"]);
  assert.deepEqual(Object.fromEntries(peticiones[0]?.url.searchParams ?? []), {
    select: "comprador_id,vendedor_id",
    id: `eq.${CHAT}`,
  });
  assert.deepEqual(peticiones[1]?.cuerpo, { p_chat_id: CHAT, p_user_id: A });
  assert.deepEqual(sentry.captureException.llamadas, []);
});

test("marcarLeido: error de RPC da 503", async () => {
  const { marcarLeido, sentry } = await cargarMarcarLeido();
  const errorRpc = {
    code: "P0001",
    details: "sintetico: detalle",
    hint: "sintetico: pista",
    message: "forbidden: no eres participante de este chat",
  };
  const supabase = clienteFalso((url) =>
    url.pathname.endsWith("/chats") ? Response.json([chatEntre(A, B)]) : Response.json(errorRpc, { status: 400 }),
  );

  const resultado = await marcarLeido({ supabase, userId: A }, CHAT);

  assert.deepEqual(resultado, { ok: false, status: 503 });
  // Los tags y lo que Postgres dice del error; ni el id del chat ni el de la cuenta.
  assert.deepEqual(sentry.captureException.llamadas, [
    [
      errorRpc,
      {
        tags: { action: "markAsRead" },
        extra: { code: errorRpc.code, details: errorRpc.details, hint: errorRpc.hint },
      },
    ],
  ]);
  assert.doesNotMatch(JSON.stringify(sentry.captureException.llamadas), new RegExp(A));
  assert.doesNotMatch(JSON.stringify(sentry.captureException.llamadas), new RegExp(CHAT));
});

test("marcarLeido: un chatId que no es uuid da 400 sin pedir nada", async () => {
  const { marcarLeido, sentry } = await cargarMarcarLeido();
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => sinContenido(), peticiones);

  const resultado = await marcarLeido({ supabase, userId: A }, "no-es-un-uuid");

  assert.deepEqual(resultado, { ok: false, status: 400 });
  assert.deepEqual(peticiones, []);
  assert.deepEqual(sentry.captureException.llamadas, []);
});

test("marcarLeido: si la consulta de membresia falla da 503 sin RPC", async () => {
  const { marcarLeido, sentry } = await cargarMarcarLeido();
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(
    () => errorPostgrest(500, { code: "XX000", message: "sintetico: la base no contesta" }),
    peticiones,
  );

  const resultado = await marcarLeido({ supabase, userId: A }, CHAT);

  assert.deepEqual(resultado, { ok: false, status: 503 });
  assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats"]);
  // Solo se registra el fallo de la RPC, no el de la membresia.
  assert.deepEqual(sentry.captureException.llamadas, []);
});

// --- ocultar ----------------------------------------------------------------

test("ocultar solo toca lo de su lado: la marca, la fecha y sus pendientes, que quedan en cero", async () => {
  for (const [lado, chat] of [["comprador", chatEntre(A, B)], ["vendedor", chatEntre(B, A)]] as const) {
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso(
      (_url, metodo) => (metodo === "GET" ? Response.json(chat) : sinContenido()),
      peticiones,
    );

    const resultado = await ocultarChat({ supabase, userId: A }, CHAT);

    assert.deepEqual(resultado, { success: true });
    assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats", "PATCH /rest/v1/chats"]);
    const patch = peticiones[1];
    assert.deepEqual(Object.fromEntries(patch?.url.searchParams ?? []), { id: `eq.${CHAT}` });
    const { [`deleted_at_${lado}`]: borrado, ...marcas } = patch?.cuerpo as Record<string, unknown>;
    assert.deepEqual(marcas, { [`oculto_para_${lado}`]: true, [`no_leidos_${lado}`]: 0 });
    assert.ok(!Number.isNaN(Date.parse(String(borrado))), `deleted_at_${lado} es una fecha`);
  }
});

test("ocultar no participante: «Sin permiso» sin PATCH", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(
    (_url, metodo) => (metodo === "GET" ? Response.json(chatEntre(B, C)) : sinContenido()),
    peticiones,
  );

  const resultado = await ocultarChat({ supabase, userId: A }, CHAT);

  assert.deepEqual(resultado, { error: "Sin permiso" });
  assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats"]);
});

// --- anteriores ---------------------------------------------------------------

/** 50 mensajes del mas nuevo al mas viejo, como contesta la consulta en DESC. */
const PAGINA_DESC = Array.from({ length: 50 }, (_, i) => {
  const n = 50 - i;
  return { id: `m${n}`, chat_id: CHAT, autor_id: B, texto: `mensaje ${n}`, created_at: `2026-11-30T00:00:${String(n).padStart(2, "0")}Z` };
});

test("anteriores: cursor inválido no pide nada", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => Response.json([]), peticiones);

  const resultado = await mensajesAnteriores({ supabase, userId: A }, { chatId: CHAT, cursor: "no-es-una-fecha" });

  assert.deepEqual(resultado, { items: [], nextCursor: null, error: "Cursor invalido" });
  assert.deepEqual(peticiones, []);
});

test("anteriores: el límite se acota a 50", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(
    (url) => (url.pathname.endsWith("/chats") ? Response.json(chatEntre(A, B)) : Response.json(PAGINA_DESC)),
    peticiones,
  );

  const resultado = await mensajesAnteriores({ supabase, userId: A }, { chatId: CHAT, cursor: CURSOR, limit: 500 });

  assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats", "GET /rest/v1/messages"]);
  assert.deepEqual(Object.fromEntries(peticiones[1]?.url.searchParams ?? []), {
    select: COLUMNAS_MENSAJES,
    chat_id: `eq.${CHAT}`,
    created_at: `lt.${CURSOR}`,
    order: "created_at.desc",
    limit: "50",
  });
  // La pagina llega llena con el tope acotado: ascendente, y el cursor siguiente
  // es el mas viejo de la pagina.
  assert.equal(resultado.items.length, 50);
  assert.equal(resultado.items[0]?.id, "m1");
  assert.equal(resultado.items[49]?.id, "m50");
  assert.equal(resultado.nextCursor, "2026-11-30T00:00:01Z");
});

test("anteriores: respeta deleted_at de su lado", async () => {
  // A compra en uno y vende en el otro; en los dos, su borrado es BORRADO.
  for (const chat of [
    chatEntre(A, B, { comprador: BORRADO, vendedor: BORRADO_AJENO }),
    chatEntre(B, A, { comprador: BORRADO_AJENO, vendedor: BORRADO }),
  ]) {
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso(
      (url) => (url.pathname.endsWith("/chats") ? Response.json(chat) : Response.json([])),
      peticiones,
    );

    const resultado = await mensajesAnteriores({ supabase, userId: A }, { chatId: CHAT, cursor: CURSOR });

    assert.deepEqual(resultado, { items: [], nextCursor: null });
    assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats", "GET /rest/v1/messages"]);
    assert.deepEqual(peticiones[1]?.url.searchParams.getAll("created_at"), [`lt.${CURSOR}`, `gt.${BORRADO}`]);
  }
});

test("anteriores: un chat ajeno devuelve «No autorizado» sin pedir mensajes", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => Response.json(chatEntre(B, C)), peticiones);

  const resultado = await mensajesAnteriores({ supabase, userId: A }, { chatId: CHAT, cursor: CURSOR });

  assert.deepEqual(resultado, { items: [], nextCursor: null, error: "No autorizado" });
  assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats"]);
});

test("anteriores: un chat que la RLS no deja ver devuelve «Chat no encontrado»", async () => {
  const peticiones: Peticion[] = [];
  // .single() sin filas: PostgREST contesta 406 y supabase-js deja data en null.
  const supabase = clienteFalso(
    () => errorPostgrest(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }),
    peticiones,
  );

  const resultado = await mensajesAnteriores({ supabase, userId: A }, { chatId: CHAT, cursor: CURSOR });

  assert.deepEqual(resultado, { items: [], nextCursor: null, error: "Chat no encontrado" });
  assert.deepEqual(rutas(peticiones), ["GET /rest/v1/chats"]);
});

// --- no leidos ----------------------------------------------------------------

test("contarNoLeidos: la base suma los mensajes, en una sola consulta", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => Response.json({ chats: 2, mensajes: 9 }), peticiones);

  assert.deepEqual(await contarNoLeidos({ supabase, userId: A }), { count: 9, userId: A, error: null });
  assert.deepEqual(rutas(peticiones), ["POST /rest/v1/rpc/mis_chats_sin_leer"]);
});

test("contarNoLeidos: si la base falla da 0 con el error fijo, sin preguntar otra vez", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => errorPostgrest(500, { code: "XX000", message: "sintetico: falla" }), peticiones);

  assert.deepEqual(await contarNoLeidos({ supabase, userId: A }), { count: 0, userId: A, error: "No se pudo actualizar el contador" });
  assert.equal(peticiones.length, 1);
});

/** La base que todavia no tiene la funcion que suma. */
const sinLaFuncion = (responder: (url: URL) => Response) => (url: URL) =>
  url.pathname.includes("/rpc/") ? errorPostgrest(404, { code: "PGRST202", message: "sintetico: no existe" }) : responder(url);

test("contarNoLeidos: si falla cualquiera de los dos lados da 0 con el error fijo", async () => {
  for (const fallaEl of ["no_leidos_comprador", "no_leidos_vendedor"]) {
    const supabase = clienteFalso(sinLaFuncion((url) =>
      url.searchParams.get("select") === fallaEl
        ? errorPostgrest(500, { code: "XX000", message: "sintetico: falla" })
        : Response.json([{ no_leidos_comprador: 5, no_leidos_vendedor: 5 }]),
    ));

    const resultado = await contarNoLeidos({ supabase, userId: A });

    assert.deepEqual(resultado, { count: 0, userId: A, error: "No se pudo actualizar el contador" });
  }
});

test("contarNoLeidos: si la base todavia no tiene la funcion, suma los dos lados de los chats que se ven", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(
    sinLaFuncion((url) =>
      url.searchParams.get("select") === "no_leidos_comprador"
        ? Response.json([{ no_leidos_comprador: 2 }, { no_leidos_comprador: null }, { no_leidos_comprador: 3 }])
        : Response.json([{ no_leidos_vendedor: 4 }])),
    peticiones,
  );

  const resultado = await contarNoLeidos({ supabase, userId: A });

  assert.deepEqual(resultado, { count: 9, userId: A, error: null });
  assert.deepEqual(rutas(peticiones), ["POST /rest/v1/rpc/mis_chats_sin_leer", "GET /rest/v1/chats", "GET /rest/v1/chats"]);
  const parametros = (select: string) =>
    Object.fromEntries(peticiones.find(({ url }) => url.searchParams.get("select") === select)?.url.searchParams ?? []);
  assert.deepEqual(parametros("no_leidos_comprador"), { select: "no_leidos_comprador", comprador_id: `eq.${A}`, oculto_para_comprador: "not.is.true" });
  assert.deepEqual(parametros("no_leidos_vendedor"), { select: "no_leidos_vendedor", vendedor_id: `eq.${A}`, oculto_para_vendedor: "not.is.true" });
});

test("el globo con el que abre la app sale de contarNoLeidos, y si falla empieza en cero", async () => {
  const ChatUnreadProvider = () => null;
  for (const [contesta, esperado] of [[{ status: 200, body: [{ chats: 2, mensajes: 9 }] }, 9], [{ status: 500, body: { code: "XX000", message: "falla" } }, 0]] as const) {
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: { id: A },
      rpc: {
        mis_chats_sin_leer: () => contesta,
        mi_perfil: () => ({ status: 200, body: [{ nombre: "Ana", has_seen_onboarding: true }] }),
        avisos_legales_pendientes: () => ({ status: 200, body: [] }),
      },
    });
    const { default: Marco } = await cargarReal<{ default: (p: { children: null }) => Promise<unknown> }>("app/(marketplace)/layout.tsx", {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/headers": { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ "x-vicino-legal-confirmed": A }) },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/components/layout/chat-unread-provider": { ChatUnreadProvider },
      },
      aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/navigation/rutas-legales", "@/lib/auth/confirmacion-legal", "@/lib/chat/nucleos/no-leidos"] },
    });

    const [globo] = buscarElementos(await Marco({ children: null }), ChatUnreadProvider);

    assert.equal(globo?.props?.initialCount, esperado);
    assert.ok(!peticiones.some(({ recurso }) => recurso === "chats"), "no lee la tabla de chats");
  }
});
