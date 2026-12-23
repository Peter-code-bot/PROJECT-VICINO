/**
 * La lista de chats de una cuenta (lista-core.ts) con supabase-js de verdad y
 * un fetch falso, ruteado por url.pathname como en
 * scripts/test-navigation-critical.ts. Nada sale a la red.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { listaDeChats } from "./lista-core";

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
}

/** supabase-js real: cada peticion queda en `peticiones` y la contesta `responder`. */
function clienteFalso(responder: (url: URL) => Response, peticiones: Peticion[] = []): SupabaseClient<Database> {
  const transporte: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : entrada);
    peticiones.push({ metodo: init?.method ?? "GET", url });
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
