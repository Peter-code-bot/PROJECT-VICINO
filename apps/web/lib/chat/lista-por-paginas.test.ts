/**
 * La lista de /chat por páginas, del lado del servidor: la página que la dibuja y la
 * ruta de donde se relee (/api/session/chats). La consulta se prueba en
 * lista-core.test.ts, la pantalla en chat-list.test.ts y la función de la base en
 * scripts/test-chats-por-paginas-sql.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";
import { fetchConLimite, LIMITE_LECTURA_MS } from "../supabase/fetch-con-limite";
import { listaDeChats } from "./lista-core";
import { contarNoLeidos } from "./nucleos/no-leidos";

type Ruta = typeof import("../../app/api/session/[resource]/route");
type Pagina = { default: (props: { searchParams: Promise<object> }) => Promise<unknown> };

const YO = "00000000-0000-4000-8000-000000000001";
const persona = (id: string) => ({ id, nombre: "Ana", foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null });
const chat = (id: string) => ({
  id, updated_at: "2026-12-01T00:00:00+00:00", no_leidos_comprador: 0, no_leidos_vendedor: 0, oculto_para_comprador: false, oculto_para_vendedor: false,
  comprador: persona(YO), vendedor: persona("00000000-0000-4000-8000-000000000002"), ultimo_producto: null, messages: [],
});
const CORTE = { fecha: "2026-12-01T00:00:00+00:00", id: "c1", desde: "2026-12-02T00:00:00+00:00" };

const base = () => crearSupabaseFalso({
  usuario: { id: YO },
  tablas: { chats: [{ ...chat("c1"), deleted_at_comprador: null, deleted_at_vendedor: null }, { ...chat("c2"), deleted_at_comprador: null, deleted_at_vendedor: null }] },
  rpc: { mis_chats: () => ({ status: 200, body: { de: YO, chats: [chat("c1")], siguiente: CORTE } }) },
});

async function pedir(consulta: string) {
  const { cliente, peticiones } = base();
  const { GET } = await cargarReal<Ruta>("app/api/session/[resource]/route.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { paginaRateLimit: null, enforce: async () => ({ ok: true }), getClientIp: () => "10.0.0.1" },
    },
  });
  const respuesta = await GET(new Request(`https://vicino.test/api/session/chats${consulta}`), { params: Promise.resolve({ resource: "chats" }) });
  return { estado: respuesta.status, cuerpo: respuesta.ok ? await respuesta.json() : null, pedidas: peticiones.map(({ metodo, recurso, cuerpo }) => [metodo, recurso, cuerpo]) };
}

test("la ruta relee hasta donde ya se ve, con una sola consulta de chats", async () => {
  const { estado, cuerpo, pedidas } = await pedir("?leidos=90");
  assert.equal(estado, 200);
  assert.deepEqual(pedidas, [["POST", "rpc/mis_chats", { p_limite: 90 }]]);
  assert.equal(cuerpo.userId, YO);
  assert.deepEqual([cuerpo.value.visibleChats.map(({ id }: { id: string }) => id), cuerpo.value.siguiente], [["c1"], CORTE]);
});

test("sin decir cuántos, la ruta da la lista entera: es lo que piden las pestañas que siguen abiertas con la web anterior", async () => {
  const { cuerpo, pedidas } = await pedir("");
  assert.deepEqual(pedidas, [["GET", "chats", undefined]]);
  assert.deepEqual([cuerpo.value.visibleChats.map(({ id }: { id: string }) => id), cuerpo.value.siguiente], [["c1", "c2"], null]);
});

test("un número que no sirve se rechaza sin tocar la base", async () => {
  for (const leidos of ["0", "-1", "1001", "2.5", "todos", ""]) {
    const { estado, pedidas } = await pedir(`?leidos=${leidos}`);
    assert.deepEqual([leidos, estado, pedidas], [leidos, 400, []]);
  }
});

test("la página dibuja la primera, y con ella siembra la memoria de la pantalla", async () => {
  const { cliente, peticiones } = base();
  const ChatList = () => null;
  const { default: Pagina } = await cargarReal<Pagina>("app/(marketplace)/chat/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/navigation": { redirect: (destino: string) => { throw new Error(`redirect a ${destino}`); } },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "./chat-entry": { ChatEntry: () => null },
      "./chat-list": { ChatList },
    },
  });

  const [lista] = buscarElementos(await Pagina({ searchParams: Promise.resolve({}) }), ChatList);

  assert.deepEqual(peticiones.map(({ recurso, cuerpo }) => [recurso, cuerpo]), [["rpc/mis_chats", { p_limite: 30 }]]);
  const { value } = lista!.props!.seed as { value: { visibleChats: Array<{ id: string }>; siguiente: unknown } };
  assert.deepEqual([value.visibleChats.map(({ id }) => id), value.siguiente], [["c1"], CORTE]);
});

test("si la base no contesta, la lista y la cuenta se rinden a los quince segundos, como las demás lecturas", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const base = "https://sintetico.supabase.invalid";
  const sinRespuesta: typeof fetch = (_url, init) =>
    new Promise((_responder, fallar) => { init?.signal?.addEventListener("abort", () => fallar(init.signal?.reason), { once: true }); });
  const supabase = createClient<Database>(base, "llave-sintetica", { accessToken: async () => "token-sintetico", global: { fetch: fetchConLimite(sinRespuesta, base) } });
  const vueltas = async () => { for (let i = 0; i < 20; i++) await new Promise((seguir) => setImmediate(seguir)); };
  let lista = "esperando";
  let cuenta: string | null = "esperando";
  void listaDeChats({ supabase, userId: YO }, 30).catch((error: { message: string }) => { lista = error.message; });
  void contarNoLeidos({ supabase, userId: YO }).then(({ error }) => { cuenta = error; });

  await vueltas();
  t.mock.timers.tick(LIMITE_LECTURA_MS - 1);
  await vueltas();
  assert.deepEqual([lista, cuenta], ["esperando", "esperando"]);
  t.mock.timers.tick(1);
  await vueltas();

  assert.match(lista, /VICINO_READ_TIMEOUT/);
  assert.equal(cuenta, "No se pudo actualizar el contador");
});
