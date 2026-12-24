/**
 * La carga de /chat/<id> (cargar-chat.ts) con supabase-js de verdad y un fetch
 * falso, ruteado por url.pathname como en scripts/test-navigation-critical.ts.
 * Nada sale a la red.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { cargarChat, type DatosChat, type ResultadoCargarChat } from "./cargar-chat";

const A = "00000000-0000-4000-8000-00000000000a"; // quien abre el chat
const B = "00000000-0000-4000-8000-00000000000b"; // la otra persona del chat
const C = "00000000-0000-4000-8000-00000000000c"; // ajena al chat
const CHAT = "10000000-0000-4000-8000-000000000001";
const BORRADO = "2026-09-01T00:00:00Z";

// Los select tal como viajan: postgrest-js les quita los espacios.
const COLUMNAS_CHAT =
  "id,comprador_id,vendedor_id,ultimo_producto_id,producto_revision," +
  "deleted_at_comprador,deleted_at_vendedor," +
  "comprador:profiles!comprador_id(id,nombre,foto,trust_level,is_verified,es_vendedor,seller_type,nombre_negocio)," +
  "vendedor:profiles!vendedor_id(id,nombre,foto,trust_level,is_verified,es_vendedor,seller_type,nombre_negocio)," +
  "ultimo_producto:products_services!ultimo_producto_id(id,titulo,precio,modo_precio,precio_negociable,imagen_principal,creador_id,estatus,is_hidden,slug,categoria)";
const COLUMNAS_VENTAS =
  "id,product_id,buyer_id,seller_id,precio_acordado,cantidad," +
  "metodo_pago,tipo_entrega,status,initiated_by," +
  "buyer_confirmed,seller_confirmed,created_at,purchase_intent_message_id," +
  "products_services(id,titulo,slug,categoria,imagen_principal)";
const COLUMNAS_MENSAJES =
  "id,chat_id,autor_id,texto,attachments,created_at,leido_por_comprador,leido_por_vendedor," +
  "message_type,intent_status,publicacion_id,sale_confirmation_id";

const PRODUCTO = {
  id: "20000000-0000-4000-8000-000000000001",
  titulo: "Mesa",
  precio: 25,
  modo_precio: "precio",
  precio_negociable: false,
  imagen_principal: null,
  creador_id: B,
  estatus: "disponible",
  is_hidden: false,
  slug: "mesa",
  categoria: "muebles",
};

const VENTA = {
  id: "40000000-0000-4000-8000-000000000001",
  product_id: PRODUCTO.id,
  buyer_id: A,
  seller_id: B,
  precio_acordado: 25,
  cantidad: 1,
  metodo_pago: null,
  tipo_entrega: "pickup",
  status: "pending_confirmation",
  initiated_by: B,
  buyer_confirmed: false,
  seller_confirmed: true,
  created_at: "2026-12-01T00:01:00Z",
  purchase_intent_message_id: null,
  products_services: { id: PRODUCTO.id, titulo: "Mesa", slug: "mesa", categoria: "hogar", imagen_principal: null },
};

/** 50 mensajes del mas nuevo al mas viejo, como contesta la consulta en DESC. */
const MENSAJES_DESC = Array.from({ length: 50 }, (_, i) => {
  const n = 50 - i;
  return { id: `m${n}`, chat_id: CHAT, autor_id: B, texto: `mensaje ${n}`, created_at: `2026-12-01T00:00:${String(n).padStart(2, "0")}Z` };
});
const IDS_ASCENDENTES = Array.from({ length: 50 }, (_, i) => `m${i + 1}`);

interface Peticion {
  metodo: string;
  url: URL;
}

/** supabase-js real: cada peticion queda en `peticiones` y la contesta `responder`. */
function clienteFalso(
  responder: (url: URL) => Response | Promise<Response>,
  peticiones: Peticion[] = [],
): SupabaseClient<Database> {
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

function perfil(id: string, nombre: string) {
  return { id, nombre, foto: null, trust_level: "nuevo", is_verified: false, es_vendedor: false, seller_type: null, nombre_negocio: null };
}

function chatEntre(compradorId: string, vendedorId: string, borrados: { comprador?: string; vendedor?: string } = {}) {
  return {
    id: CHAT,
    comprador_id: compradorId,
    vendedor_id: vendedorId,
    ultimo_producto_id: PRODUCTO.id,
    producto_revision: 7,
    deleted_at_comprador: borrados.comprador ?? null,
    deleted_at_vendedor: borrados.vendedor ?? null,
    comprador: perfil(compradorId, "Quien compra"),
    vendedor: perfil(vendedorId, "Quien vende"),
    ultimo_producto: PRODUCTO,
  };
}

/** Lo que contesta PostgREST a `.single()` cuando la RLS no deja ver la fila. */
function ceroFilas(): Response {
  return Response.json(
    { code: "PGRST116", details: "The result contains 0 rows", hint: null, message: "JSON object requested, multiple (or no) rows returned" },
    { status: 406 },
  );
}

function caida(): Response {
  return Response.json({ code: "PGRST000", details: null, hint: null, message: "sintetico: sin conexion" }, { status: 503 });
}

function rutas(peticiones: Peticion[]): string[] {
  return peticiones.map(({ url }) => url.pathname);
}

function parametros(peticiones: Peticion[], tabla: string): Record<string, string> {
  const peticion = peticiones.find(({ url }) => url.pathname === `/rest/v1/${tabla}`);
  assert.ok(peticion, `no salio ninguna peticion a ${tabla}`);
  return Object.fromEntries(peticion.url.searchParams);
}

function datosDe(resultado: ResultadoCargarChat): DatosChat {
  if (resultado.estado !== "ok") throw new Error(`se esperaba ok y llego ${JSON.stringify(resultado)}`);
  return resultado.datos;
}

test("no participante: no_encontrado sin pedir mensajes", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(
    (url) => (url.pathname.endsWith("/chats") ? Response.json(chatEntre(B, C)) : Response.json([])),
    peticiones,
  );

  const resultado = await cargarChat({ supabase, userId: A }, { chatId: CHAT });

  assert.deepEqual(resultado, { estado: "no_encontrado" });
  assert.deepEqual(rutas(peticiones), ["/rest/v1/chats"]);
});

test("PGRST116: no_encontrado", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso((url) => (url.pathname.endsWith("/chats") ? ceroFilas() : Response.json([])), peticiones);

  const resultado = await cargarChat({ supabase, userId: A }, { chatId: CHAT });

  assert.deepEqual(resultado, { estado: "no_encontrado" });
  assert.deepEqual(rutas(peticiones), ["/rest/v1/chats"]);
});

test("error de chats: error chat", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso((url) => (url.pathname.endsWith("/chats") ? caida() : Response.json([])), peticiones);

  const resultado = await cargarChat({ supabase, userId: A }, { chatId: CHAT });

  assert.deepEqual(resultado, { estado: "error", motivo: "chat" });
  assert.deepEqual(rutas(peticiones), ["/rest/v1/chats"]);
});

test("error de mensajes: error mensajes", async () => {
  const supabase = clienteFalso((url) => {
    if (url.pathname.endsWith("/chats")) return Response.json(chatEntre(A, B));
    if (url.pathname.endsWith("/messages")) {
      return Response.json({ code: "57014", details: null, hint: null, message: "sintetico: statement timeout" }, { status: 500 });
    }
    return Response.json([]);
  });

  const resultado = await cargarChat({ supabase, userId: A }, { chatId: CHAT });

  assert.deepEqual(resultado, { estado: "error", motivo: "mensajes" });
});

test("los 50 más recientes en orden ascendente y la semilla de ventas no bloquea", async () => {
  let soltarVentas: () => void = () => undefined;
  const ventasRetenidas = new Promise<void>((resolver) => {
    soltarVentas = resolver;
  });
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(async (url) => {
    if (url.pathname.endsWith("/chats")) return Response.json(chatEntre(A, B));
    if (url.pathname.endsWith("/messages")) return Response.json(MENSAJES_DESC);
    if (url.pathname.endsWith("/sale_confirmations")) {
      await ventasRetenidas;
      return Response.json([VENTA]);
    }
    return Response.json([{ id: PRODUCTO.id }]);
  }, peticiones);

  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    const resultado = await Promise.race([
      cargarChat({ supabase, userId: A }, { chatId: CHAT }),
      new Promise<never>((_, rechazar) => {
        reloj = setTimeout(() => rechazar(new Error("la semilla de ventas freno la carga")), 1000);
      }),
    ]);
    const datos = datosDe(resultado);

    assert.deepEqual(
      datos.initialMessages.map((mensaje) => mensaje.id),
      IDS_ASCENDENTES,
    );
    assert.deepEqual(parametros(peticiones, "messages"), {
      select: COLUMNAS_MENSAJES,
      chat_id: `eq.${CHAT}`,
      order: "created_at.desc,id.desc",
      limit: "50",
    });
    // La semilla salio a la par de los mensajes y sigue sin contestar.
    assert.deepEqual(parametros(peticiones, "sale_confirmations"), {
      select: COLUMNAS_VENTAS,
      chat_id: `eq.${CHAT}`,
      status: "in.(pending_confirmation,completed)",
      order: "created_at.desc",
      limit: "5",
    });
    // Pintar es solo lectura.
    assert.deepEqual([...new Set(peticiones.map(({ metodo }) => metodo))], ["GET"]);

    soltarVentas();
    assert.deepEqual(await datos.salesSeed, { ok: true, sales: [VENTA] });
  } finally {
    clearTimeout(reloj);
    soltarVentas();
  }
});

test("del lado de quien vende: su borrado, la otra persona y la sonda de catalogo caida", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso((url) => {
    if (url.pathname.endsWith("/chats")) {
      return Response.json(chatEntre(B, A, { comprador: "2026-10-01T00:00:00Z", vendedor: BORRADO }));
    }
    if (url.pathname.endsWith("/products_services")) return caida();
    return Response.json([]);
  }, peticiones);

  const { salesSeed, initialMessages, ...resto } = datosDe(await cargarChat({ supabase, userId: A }, { chatId: CHAT }));

  assert.deepEqual(resto, {
    chatId: CHAT,
    inquiryProduct: null,
    deletedAt: BORRADO,
    currentUserId: A,
    isBuyer: false,
    otherUser: perfil(B, "Quien compra"),
    product: PRODUCTO,
    productRevision: 7,
    // null = no se pudo saber: la ventana deja el boton como estaba.
    hayProductosDisponibles: null,
  });
  assert.deepEqual(initialMessages, []);
  assert.deepEqual(await salesSeed, { ok: true, sales: [] });
  assert.deepEqual(parametros(peticiones, "chats"), { select: COLUMNAS_CHAT, id: `eq.${CHAT}` });
  assert.equal(parametros(peticiones, "messages").created_at, `gt.${BORRADO}`);
  assert.deepEqual(parametros(peticiones, "products_services"), {
    select: "id",
    creador_id: `in.(${B},${A})`,
    estatus: "eq.disponible",
    is_hidden: "eq.false",
    limit: "1",
  });
});
