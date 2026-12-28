/**
 * Las conversaciones de WhatsApp en /chat, del lado del servidor: getChatList
 * (la lista) y getTotalUnreadChats (el globo), con los nucleos de verdad
 * (lista-core.ts y nucleos/no-leidos.ts) y solo Supabase y Sentry sustituidos.
 *
 * La regla que cuidan: WhatsApp se suma a los chats de VICINO y nunca los
 * tapa. Si su lectura falla, la lista y el contador de VICINO siguen.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { sinFunciones } from "../pruebas/supabase-falso";

type ModuloLista = typeof import("../chat-list-data");
type Acciones = typeof import("../../app/(marketplace)/chat/actions");

const NEGOCIO = "aaaaaaaa-0000-4000-8000-000000000001";
const CLIENTE = "dddddddd-0000-4000-8000-000000000004";
const SIN_RESPUESTA = { data: null, error: { message: "WhatsApp caido" } };

interface Respuesta {
  data: unknown;
  error: { message: string } | null;
}
/** Tabla -> que contesta, segun las columnas que se le piden. */
type Respuestas = Record<string, (columnas: string) => Respuesta>;

const perfil = (id: string) => ({ id, nombre: "Perfil", foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null });

const CHAT = {
  id: "c-1",
  updated_at: "2026-12-01T10:00:00Z",
  no_leidos_comprador: 0,
  no_leidos_vendedor: 3,
  oculto_para_comprador: false,
  oculto_para_vendedor: false,
  comprador: perfil(CLIENTE),
  vendedor: perfil(NEGOCIO),
  ultimo_producto: null,
  deleted_at_comprador: null,
  deleted_at_vendedor: null,
  messages: [],
};
const CONVERSACION = {
  id: "w-1",
  wa_id: "5212220000001",
  nombre_perfil: "Juan",
  ultimo_mensaje_texto: "Hola",
  ultimo_mensaje_at: "2026-12-01T11:00:00Z",
  no_leidos: 2,
};

const ok = (data: unknown): Respuesta => ({ data, error: null });

/** Lo que contesta la base cuando todo va bien: un chat, un numero conectado y una conversacion. */
const TODO_BIEN: Respuestas = {
  chats: (columnas) => {
    if (columnas.trim() === "no_leidos_comprador") return ok([]);
    if (columnas.trim() === "no_leidos_vendedor") return ok([{ no_leidos_vendedor: 3 }]);
    return ok([CHAT]);
  },
  canales_whatsapp: () => ok({ id: "canal-1" }),
  conversaciones_whatsapp: () => ok([CONVERSACION]),
};

/** Un cliente de Supabase que contesta por tabla y apunta cuales se consultaron, y que se quito de cada una. */
function clienteFalso(respuestas: Respuestas) {
  const tablas: string[] = [];
  const quitadas: unknown[][] = [];
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: NEGOCIO } }, error: null }) },
    rpc: sinFunciones,
    from(tabla: string) {
      tablas.push(tabla);
      let columnas = "";
      const cadena: Record<string, unknown> = {
        select(texto: string) {
          columnas = texto;
          return cadena;
        },
        then(alCumplir: (r: Respuesta) => unknown, alFallar: (e: unknown) => unknown) {
          const contesta = respuestas[tabla];
          assert.ok(contesta, `consulta inesperada a ${tabla}`);
          return Promise.resolve(contesta(columnas)).then(alCumplir, alFallar);
        },
      };
      for (const metodo of ["eq", "gt", "or", "order", "limit", "maybeSingle", "throwOnError"]) cadena[metodo] = () => cadena;
      cadena.not = (...filtro: unknown[]) => (quitadas.push([tabla, ...filtro]), cadena);
      return cadena;
    },
  };
  return { supabase, tablas, quitadas };
}

async function cargar<T>(archivo: string, respuestas: Respuestas, bandera: "0" | "1") {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = bandera;
  const { supabase, tablas, quitadas } = clienteFalso(respuestas);
  const sentry = sentryEspia();
  const modulo = await cargarReal<T>(archivo, {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => supabase },
      "@sentry/nextjs": sentry,
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/wallet/sincronizar": { drenarColaWallet: async () => {} },
      "@/lib/rate-limit": { writeRateLimit: null, chatReadRateLimit: null, enforce: async () => ({ ok: true }) },
      "next/navigation": { redirect: () => assert.fail("redirect inesperado") },
      "next/server": { after: () => {} },
    },
  });
  return { modulo, tablas, quitadas, sentry };
}

const cargarLista = (respuestas: Respuestas = TODO_BIEN, bandera: "0" | "1" = "1") =>
  cargar<ModuloLista>("lib/chat-list-data.ts", respuestas, bandera);
const cargarAcciones = (respuestas: Respuestas = TODO_BIEN, bandera: "0" | "1" = "1") =>
  cargar<Acciones>("app/(marketplace)/chat/actions.ts", respuestas, bandera);

test("la lista trae los chats de VICINO y, aparte, las conversaciones de WhatsApp", async () => {
  const { modulo } = await cargarLista();
  const lista = await modulo.getChatList();
  assert.equal(lista?.userId, NEGOCIO);
  assert.deepEqual(lista?.value.visibleChats.map((chat) => chat.id), ["c-1"]);
  // La base de antes de 20261227000700 no trae el nombre de usuario: va en null.
  assert.deepEqual(lista?.value.whatsapp, { conversaciones: [{ ...CONVERSACION, usuario_perfil: null }], error: false, porReconectar: [] });
});

test("dice si hay que volver a conectar el número", async () => {
  const dosDias = { fuera_de_la_nube_desde: "2026-01-01T00:00:00Z", fuera_de_la_nube_hasta: "2026-01-02T00:00:00Z" };
  for (const [numero, porReconectar] of [
    [{ conexion: "reconectar" }, ["whatsapp"]],
    [{ conexion: "bien" }, []],
    [{ conexion: "desconectada" }, []],
    // La base de antes de 20261228000000 no trae la columna.
    [{}, []],
    // Meta ya no lo tiene en su nube: en «Mis redes» también se arregla con «Volver a conectar».
    [{ conexion: "bien", ...dosDias }, ["whatsapp"]],
    [{ conexion: "desconectada", ...dosDias }, []],
  ] as const) {
    const { modulo } = await cargarLista({ ...TODO_BIEN, canales_whatsapp: () => ok({ id: "canal-1", estado: "activo", ...numero }) });
    assert.deepEqual((await modulo.getChatList())?.value.whatsapp?.porReconectar, porReconectar, JSON.stringify(numero));
  }
});

test("la lista no lleva el identificador del cliente ni la conversación que se juntó con otra", async () => {
  const nuevas = { canal_id: "canal-1", bsuid: null, usuario_perfil: null, unida_a: null };
  const sinNumero = { ...CONVERSACION, ...nuevas, id: "w-2", wa_id: null, bsuid: "MX.13491208655302741918", usuario_perfil: "juan.mx" };
  const junta = { ...CONVERSACION, ...nuevas, id: "w-3", wa_id: null, nombre_perfil: null, ultimo_mensaje_at: null, unida_a: "w-1" };
  const { modulo } = await cargarLista({
    ...TODO_BIEN,
    conversaciones_whatsapp: () => ok([{ ...CONVERSACION, ...nuevas }, sinNumero, junta]),
  });
  assert.deepEqual((await modulo.getChatList())?.value.whatsapp?.conversaciones, [
    { ...CONVERSACION, usuario_perfil: null },
    { ...CONVERSACION, id: "w-2", wa_id: null, usuario_perfil: "juan.mx" },
  ]);
});

test("la conversación que su tienda borró no sale en la lista: se quedó sin ningún mensaje", async () => {
  const { modulo, quitadas } = await cargarLista();
  await modulo.getChatList();
  assert.deepEqual(quitadas.filter(([tabla]) => tabla === "conversaciones_whatsapp"), [["conversaciones_whatsapp", "ultimo_mensaje_at", "is", null]]);
});

test("si WhatsApp falla, los chats de VICINO siguen y el fallo se avisa", async () => {
  const { modulo, sentry } = await cargarLista({ ...TODO_BIEN, conversaciones_whatsapp: () => SIN_RESPUESTA });
  const lista = await modulo.getChatList();
  assert.deepEqual(lista?.value.visibleChats.map((chat) => chat.id), ["c-1"]);
  assert.deepEqual(lista?.value.whatsapp, { conversaciones: [], error: true });
  assert.deepEqual(sentry.captureException.llamadas.map(([, contexto]) => contexto), [
    { tags: { surface: "chat", query: "chat_list_whatsapp" } },
  ]);
});

test("sin numero conectado, o con la bandeja apagada, la lista no lleva WhatsApp", async () => {
  const sinNumero = await cargarLista({ ...TODO_BIEN, canales_whatsapp: () => ok(null) });
  assert.equal((await sinNumero.modulo.getChatList())?.value.whatsapp, null);

  const apagada = await cargarLista(TODO_BIEN, "0");
  assert.equal((await apagada.modulo.getChatList())?.value.whatsapp, null);
  assert.deepEqual(apagada.tablas, ["chats"], "apagada no consulta las tablas de WhatsApp");
});

test("el globo suma los no leidos de VICINO y los de WhatsApp", async () => {
  const { modulo } = await cargarAcciones();
  assert.deepEqual(await modulo.getTotalUnreadChats(), { userId: NEGOCIO, count: 5, error: null });
});

test("si WhatsApp falla, el globo cuenta los de VICINO y el fallo se avisa", async () => {
  const { modulo, sentry } = await cargarAcciones({ ...TODO_BIEN, conversaciones_whatsapp: () => SIN_RESPUESTA });
  assert.deepEqual(await modulo.getTotalUnreadChats(), { userId: NEGOCIO, count: 3, error: null });
  assert.deepEqual(sentry.captureException.llamadas.map(([, contexto]) => contexto), [
    { tags: { action: "getTotalUnreadChats", paso: "whatsapp" } },
  ]);
});

test("si fallan los de VICINO, el globo da error y no el numero de WhatsApp solo", async () => {
  const { modulo } = await cargarAcciones({ ...TODO_BIEN, chats: () => ({ data: null, error: { message: "caida" } }) });
  assert.deepEqual(await modulo.getTotalUnreadChats(), {
    userId: NEGOCIO,
    count: 0,
    error: "No se pudo actualizar el contador",
  });
});

test("si fallan los dos, el globo da el error de VICINO sin otro aviso por WhatsApp", async () => {
  const { modulo, sentry } = await cargarAcciones({
    ...TODO_BIEN,
    chats: () => ({ data: null, error: { message: "caida" } }),
    conversaciones_whatsapp: () => SIN_RESPUESTA,
  });
  assert.equal((await modulo.getTotalUnreadChats()).error, "No se pudo actualizar el contador");
  assert.equal(sentry.captureException.llamadas.length, 0, "en una caida no se suma un aviso por consulta del globo");
});

test("con la bandeja apagada el globo no consulta WhatsApp", async () => {
  const { modulo, tablas } = await cargarAcciones(TODO_BIEN, "0");
  assert.deepEqual(await modulo.getTotalUnreadChats(), { userId: NEGOCIO, count: 3, error: null });
  assert.deepEqual(tablas, ["chats", "chats"]);
});
