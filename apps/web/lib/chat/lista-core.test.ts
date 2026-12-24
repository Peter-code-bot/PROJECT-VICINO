/**
 * La lista de chats de una cuenta (lista-core.ts) con supabase-js de verdad y
 * un fetch falso, ruteado por url.pathname como en
 * scripts/test-navigation-critical.ts. Nada sale a la red.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { chatsDeClientes, listaDeChats, masChats, unirChats, type ChatDeLista } from "./lista-core";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

/** El select de la lista tal como viaja: postgrest-js le quita los espacios. */
const COLUMNAS_LISTA =
  "id,updated_at,no_leidos_comprador,no_leidos_vendedor," +
  "oculto_para_comprador,oculto_para_vendedor," +
  "deleted_at_comprador,deleted_at_vendedor," +
  "comprador:profiles!comprador_id(id,nombre,foto,es_vendedor,seller_type,nombre_negocio)," +
  "vendedor:profiles!vendedor_id(id,nombre,foto,es_vendedor,seller_type,nombre_negocio)," +
  "ultimo_producto:products_services!ultimo_producto_id(titulo)," +
  "messages!messages_chat_id_fkey(autor_id,texto,attachments,message_type,created_at)";

interface Peticion {
  metodo: string;
  url: URL;
  cuerpo?: unknown;
}

/** supabase-js real: cada peticion queda en `peticiones` y la contesta `responder`. */
function clienteFalso(responder: (url: URL) => Response, peticiones: Peticion[] = []): SupabaseClient<Database> {
  const transporte: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : entrada);
    peticiones.push({ metodo: init?.method ?? "GET", url, cuerpo: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return responder(url);
  };
  return createClient<Database>("https://sintetico.supabase.invalid", "anon-sintetica", {
    accessToken: async () => "token-sintetico",
    global: { fetch: transporte },
  });
}

function fila(id: string, compradorId: string, ocultoComprador: boolean, ocultoVendedor: boolean) {
  return {
    id,
    updated_at: "2026-12-01T00:00:00Z",
    no_leidos_comprador: 0,
    no_leidos_vendedor: 0,
    oculto_para_comprador: ocultoComprador,
    oculto_para_vendedor: ocultoVendedor,
    comprador: { id: compradorId },
    vendedor: null,
    ultimo_producto: null,
    deleted_at_comprador: null as string | null,
    deleted_at_vendedor: null as string | null,
    messages: [] as unknown[],
  };
}

test("pide los chats donde participa, con su ultimo mensaje, en una sola consulta", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => Response.json([]), peticiones);

  await listaDeChats({ supabase, userId: A });

  assert.deepEqual(peticiones.map(({ metodo, url }) => `${metodo} ${url.pathname}`), ["GET /rest/v1/chats"]);
  const parametros = Object.fromEntries(peticiones[0]?.url.searchParams ?? []);
  assert.deepEqual(parametros, {
    select: COLUMNAS_LISTA,
    or: `(comprador_id.eq.${A},vendedor_id.eq.${A})`,
    order: "updated_at.desc",
    "messages.order": "created_at.desc,id.desc",
    "messages.limit": "1",
  });
});

test("devuelve solo los visibles de su lado", async () => {
  const supabase = clienteFalso((url) =>
    url.pathname.endsWith("/chats")
      ? Response.json([
          // A compra: cuenta su marca de comprador, no la del otro lado.
          fila("compra-visible", A, false, true),
          fila("compra-oculta", A, true, false),
          // A vende: cuenta su marca de vendedor.
          fila("venta-visible", B, true, false),
          fila("venta-oculta", C, false, true),
        ])
      : Response.json({ message: `ruta inesperada ${url.pathname}` }, { status: 500 }),
  );

  const lista = await listaDeChats({ supabase, userId: A });

  assert.equal(lista.userId, A);
  assert.equal(lista.value.userId, A);
  assert.deepEqual(
    lista.value.visibleChats.map((chat) => chat.id),
    ["compra-visible", "venta-visible"],
  );
  assert.equal(lista.value.siguiente, null, "vino entera");
});

test("cada chat lleva su ultimo mensaje ya en texto, sin el que borro esta cuenta ni lo que no se pinta", async () => {
  const mensaje = { autor_id: C, texto: "Hola", attachments: [], message_type: "user_text", created_at: "2026-12-01T10:00:00+00:00" };
  const despues = "2026-12-01T11:00:00+00:00";
  const supabase = clienteFalso(() =>
    Response.json([
      { ...fila("ajeno", A, false, false), messages: [mensaje] },
      { ...fila("propio", A, false, false), messages: [{ ...mensaje, autor_id: A }] },
      { ...fila("sin-mensajes", A, false, false) },
      // Cada lado tiene su marca de borrado: aqui cuenta solo la de A.
      { ...fila("compra-borrada", A, false, false), messages: [mensaje], deleted_at_comprador: despues },
      { ...fila("la-borro-el-vendedor", A, false, false), messages: [mensaje], deleted_at_vendedor: despues },
      { ...fila("venta-borrada", C, false, false), messages: [mensaje], deleted_at_vendedor: despues },
    ]),
  );

  const { visibleChats } = (await listaDeChats({ supabase, userId: A })).value;

  assert.deepEqual(Object.fromEntries(visibleChats.map((chat) => [chat.id, chat.ultimo_mensaje])), {
    ajeno: "Hola",
    propio: "Tú: Hola",
    "sin-mensajes": null,
    "compra-borrada": null,
    "la-borro-el-vendedor": "Hola",
    "venta-borrada": null,
  });
  // Lo borrado tampoco viaja escondido en los datos de la pantalla.
  for (const chat of visibleChats) {
    for (const clave of ["messages", "deleted_at_comprador", "deleted_at_vendedor"]) assert.ok(!(clave in chat), clave);
  }
});

const conMensajes = ({ url }: Peticion) => url.searchParams.get("select")!.includes("messages!");

const falla = (code: string, status = 500) => Response.json({ code, details: null, hint: null, message: "sintetico" }, { status });

for (const [motivo, contestar] of [
  ["sin permiso", () => falla("42501", 403)], ["sin la relacion", () => falla("PGRST200", 400)], ["tardo de mas", () => falla("57014")],
] as const) {
  test(`si lo que falla es leer los mensajes (${motivo}), la lista sale sin ellos`, async () => {
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso((url) => {
      if (conMensajes({ metodo: "GET", url })) return contestar();
      const chat: Partial<ReturnType<typeof fila>> = fila("compra-visible", A, false, false);
      delete chat.messages;
      return Response.json([chat, { ...chat, id: "compra-oculta", oculto_para_comprador: true }]);
    }, peticiones);

    const { visibleChats } = (await listaDeChats({ supabase, userId: A })).value;

    assert.deepEqual(visibleChats.map(({ id, ultimo_mensaje }) => [id, ultimo_mensaje]), [["compra-visible", null]]);
    const sin = peticiones.filter((peticion) => !conMensajes(peticion)).map(({ url }) => url.searchParams);
    assert.equal(sin.length, 1);
    const con = peticiones[0]!.url.searchParams;
    assert.equal(con.get("select"), `${sin[0]!.get("select")},${COLUMNAS_LISTA.slice(COLUMNAS_LISTA.indexOf("messages!"))}`);
    for (const cual of ["or", "order"]) assert.equal(sin[0]!.get(cual), con.get(cual), cual);
  });
}

for (const [motivo, contestar] of [
  ["la red", () => { throw new TypeError("fetch failed"); }], ["la sesion", () => falla("PGRST301", 401)], ["la base", () => falla("XX000")],
] as const) {
  test(`si lo que falla es ${motivo}, no se pide otra vez sin los mensajes`, async () => {
    const peticiones: Peticion[] = [];
    await assert.rejects(listaDeChats({ supabase: clienteFalso(contestar, peticiones), userId: A }));
    assert.ok(peticiones.every(conMensajes));
  });
}

test("si la consulta falla, rechaza en vez de devolver una lista vacia", async () => {
  const supabase = clienteFalso(() =>
    Response.json({ code: "PGRST000", details: null, hint: null, message: "sintetico: sin conexion" }, { status: 503 }),
  );

  await assert.rejects(listaDeChats({ supabase, userId: A }));
});

// --- por páginas (mis_chats, 20261227000600) ----------------------------------

const CORTE = { fecha: "2026-12-01T00:00:00.123456+00:00", id: "10000000-0000-4000-8000-000000000030", desde: "2026-12-02T09:00:00.654321+00:00" };
const MENSAJE = { autor_id: A, texto: "Va", attachments: [], message_type: "user_text", created_at: "2026-12-01T10:00:00+00:00" };

/** Un chat como lo da mis_chats: sin las marcas de borrado, que se quedan en la base. */
function deLaPagina(id: string, cambios: object = {}) {
  const { deleted_at_comprador, deleted_at_vendedor, ...chat } = fila(id, A, false, false);
  assert.deepEqual([deleted_at_comprador, deleted_at_vendedor], [null, null]);
  return { ...chat, ...cambios };
}
const pagina = (cambios: object = {}) => () => Response.json({ de: A, chats: [deLaPagina("uno", { messages: [MENSAJE] }), deLaPagina("dos")], siguiente: CORTE, ...cambios });
const pedidas = (peticiones: Peticion[]) => peticiones.map(({ metodo, url }) => `${metodo} ${url.pathname}`);

test("por páginas: una sola consulta, con cuántos leídos se quieren", async () => {
  const peticiones: Peticion[] = [];
  const lista = await listaDeChats({ supabase: clienteFalso(pagina(), peticiones), userId: A }, 30);

  assert.deepEqual(pedidas(peticiones), ["POST /rest/v1/rpc/mis_chats"]);
  assert.deepEqual(peticiones[0]!.cuerpo, { p_limite: 30 });
  assert.deepEqual([lista.userId, lista.value.userId], [A, A]);
  assert.deepEqual(lista.value.visibleChats.map(({ id, ultimo_mensaje }) => [id, ultimo_mensaje]), [["uno", "Tú: Va"], ["dos", null]]);
  assert.ok(!("messages" in lista.value.visibleChats[0]!));
  assert.deepEqual(lista.value.siguiente, CORTE);
});

test("si la base todavía no tiene la función, sale la lista entera, igual que sin páginas", async () => {
  const peticiones: Peticion[] = [];
  const contestar = (url: URL) => url.pathname.includes("/rpc/") ? falla("PGRST202", 404) : Response.json([fila("uno", A, false, false), fila("oculto", A, true, false)]);
  const supabase = clienteFalso(contestar, peticiones);

  const lista = await listaDeChats({ supabase, userId: A }, 30);

  assert.deepEqual(pedidas(peticiones), ["POST /rest/v1/rpc/mis_chats", "GET /rest/v1/chats"]);
  assert.deepEqual(lista, await listaDeChats({ supabase, userId: A }));
  assert.deepEqual([lista.value.visibleChats.map(({ id }) => id), lista.value.siguiente], [["uno"], null]);
});

for (const code of ["42501", "57014"]) {
  test(`si la función no puede contestar (${code}), sale la lista entera sin el último mensaje, sin volver a pedirlo`, async () => {
    const peticiones: Peticion[] = [];
    const supabase = clienteFalso((url) => {
      if (url.pathname.includes("/rpc/")) return falla(code);
      const chat: Partial<ReturnType<typeof fila>> = fila("uno", A, false, false);
      delete chat.messages;
      return Response.json([chat]);
    }, peticiones);

    const { value } = await listaDeChats({ supabase, userId: A }, 30);

    assert.deepEqual(value.visibleChats.map(({ id, ultimo_mensaje }) => [id, ultimo_mensaje]), [["uno", null]]);
    assert.equal(value.siguiente, null);
    assert.deepEqual(peticiones.slice(1).map(conMensajes), [false]);
  });
}

for (const [motivo, contestar] of [
  ["la red", () => { throw new TypeError("fetch failed"); }], ["la sesion", () => falla("PGRST301", 401)], ["la base", () => falla("XX000")],
] as const) {
  test(`por páginas, si falla ${motivo} rechaza: ni otra consulta ni una lista vacía`, async () => {
    const peticiones: Peticion[] = [];
    const ctx = { supabase: clienteFalso(contestar, peticiones), userId: A };
    await assert.rejects(listaDeChats(ctx, 30));
    await assert.rejects(masChats(ctx, CORTE));
    assert.ok(peticiones.every(({ url }) => url.pathname === "/rest/v1/rpc/mis_chats"));
  });
}

test("la que sigue se pide desde el corte que dio la base, sin tocarlo", async () => {
  const peticiones: Peticion[] = [];
  const siguiente = await masChats({ supabase: clienteFalso(pagina({ siguiente: null }), peticiones), userId: A }, CORTE);

  assert.deepEqual(peticiones[0]!.cuerpo, { p_limite: 30, p_antes_de: CORTE.fecha, p_antes_de_id: CORTE.id, p_desde: CORTE.desde });
  assert.deepEqual(siguiente.visibleChats.map(({ id, ultimo_mensaje }) => [id, ultimo_mensaje]), [["uno", "Tú: Va"], ["dos", null]]);
  assert.equal(siguiente.siguiente, null);
});

test("si la base ya no tiene la función cuando se pide la que sigue, llega la lista entera", async () => {
  const supabase = clienteFalso((url) => url.pathname.includes("/rpc/") ? falla("PGRST202", 404) : Response.json([fila("uno", A, false, false), fila("dos", A, false, false)]));
  const { visibleChats, siguiente } = await masChats({ supabase, userId: A }, CORTE);
  assert.deepEqual([visibleChats.map(({ id }) => id), siguiente], [["uno", "dos"], null]);
});

test("los de unos clientes se piden todos de una vez", async () => {
  const peticiones: Peticion[] = [];
  const chats = await chatsDeClientes({ supabase: clienteFalso(pagina(), peticiones), userId: A }, [B, C]);

  assert.deepEqual(peticiones.map(({ cuerpo }) => cuerpo), [{ p_limite: 1000, p_clientes: [B, C] }]);
  assert.deepEqual(chats.map(({ id }) => id), ["uno", "dos"]);
});

test("si en este navegador ya entró otra cuenta, su lista no se enseña como si fuera de esta", async () => {
  for (const de of [B, null]) {
    const ctx = { supabase: clienteFalso(pagina({ de })), userId: A };
    for (const pedir of [listaDeChats(ctx, 30), masChats(ctx, CORTE), chatsDeClientes(ctx, [C])]) await assert.rejects(pedir, /otra cuenta/);
  }
});

test("al unir dos páginas nadie sale dos veces, gana la copia que llegó y el orden es el de la base", () => {
  const chat = (id: string, updated_at: string | null, ultimo_mensaje = "antes") => ({ id, updated_at, ultimo_mensaje }) as ChatDeLista;
  const actuales = [chat("c", "2026-12-03T00:00:00+00:00"), chat("b", "2026-12-02T00:00:00.000002+00:00"), chat("a", "2026-12-01T00:00:00+00:00")];
  const llegaron = [chat("a", "2026-12-04T00:00:00+00:00", "ahora"), chat("d", "2026-12-02T00:00:00.000001+00:00"), chat("e", "2026-12-02T00:00:00.000001+00:00"), chat("f", null)];

  const juntos = unirChats(actuales, llegaron);

  assert.deepEqual(juntos.map(({ id }) => id), ["f", "a", "c", "b", "e", "d"]);
  assert.equal(juntos.find(({ id }) => id === "a")!.ultimo_mensaje, "ahora");
  assert.deepEqual(actuales.map(({ id }) => id), ["c", "b", "a"], "sin tocar lo que ya habia");
});
