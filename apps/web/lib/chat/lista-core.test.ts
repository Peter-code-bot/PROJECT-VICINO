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
  "comprador:profiles!comprador_id(id,nombre,foto,es_vendedor,seller_type,nombre_negocio)," +
  "vendedor:profiles!vendedor_id(id,nombre,foto,es_vendedor,seller_type,nombre_negocio)," +
  "ultimo_producto:products_services!ultimo_producto_id(titulo)";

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
  };
}

test("pide los chats donde participa", async () => {
  const peticiones: Peticion[] = [];
  const supabase = clienteFalso(() => Response.json([]), peticiones);

  await listaDeChats({ supabase, userId: A });

  assert.deepEqual(peticiones.map(({ metodo, url }) => `${metodo} ${url.pathname}`), ["GET /rest/v1/chats"]);
  const parametros = Object.fromEntries(peticiones[0]?.url.searchParams ?? []);
  assert.deepEqual(parametros, {
    select: COLUMNAS_LISTA,
    or: `(comprador_id.eq.${A},vendedor_id.eq.${A})`,
    order: "updated_at.desc",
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

test("si la consulta falla, rechaza en vez de devolver una lista vacia", async () => {
  const supabase = clienteFalso(() =>
    Response.json({ code: "PGRST000", details: null, hint: null, message: "sintetico: sin conexion" }, { status: 503 }),
  );

  await assert.rejects(listaDeChats({ supabase, userId: A }));
});
