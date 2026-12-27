/**
 * Las conversaciones de Instagram y Messenger en /chat, del lado del servidor:
 * getChatList (la lista) y getTotalUnreadChats (el globo). Cuida la misma regla que
 * whatsapp-en-la-lista.test.ts: se suman a los chats de VICINO y nunca los tapan.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../pruebas/cargar-real";
import { sinFunciones } from "../pruebas/supabase-falso";

type ModuloLista = typeof import("../chat-list-data");
type Acciones = typeof import("../../app/(marketplace)/chat/actions");

const NEGOCIO = "aaaaaaaa-0000-4000-8000-000000000001";
const perfil = (id: string) => ({ id, nombre: "Perfil", foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null });
/** Uno sin leer por cada lado: el globo suma 2. */
const CHAT = {
  id: "c-1", updated_at: "2026-12-22T10:00:00Z", no_leidos_comprador: 1, no_leidos_vendedor: 1,
  oculto_para_comprador: false, oculto_para_vendedor: false,
  comprador: perfil("dddddddd-0000-4000-8000-000000000004"), vendedor: perfil(NEGOCIO), ultimo_producto: null,
  deleted_at_comprador: null, deleted_at_vendedor: null, messages: [],
};
const CONVERSACION = {
  id: "r-1", plataforma: "instagram", nombre_perfil: "Ana", usuario_perfil: "ana", perfil_consultado_at: "2026-12-22T09:00:00Z",
  ultimo_mensaje_texto: "Hola", ultimo_mensaje_at: "2026-12-22T11:00:00Z", no_leidos: 5,
};

interface Respuesta {
  data: unknown;
  error: { message: string } | null;
}
const ok = (data: unknown): Respuesta => ({ data, error: null });
const CAIDA: Respuesta = { data: null, error: { message: "caida" } };
/** Las que se ven: las 100 mas recientes del negocio, sin las que borro. */
const A_LA_VISTA = [
  ["conversaciones_meta", "eq", "negocio_id", NEGOCIO],
  ["conversaciones_meta", "not", "ultimo_mensaje_at", "is", null],
  ["conversaciones_meta", "order", "ultimo_mensaje_at", { ascending: false, nullsFirst: false }],
  ["conversaciones_meta", "limit", 100],
];
const FILTRAN = new Set<unknown>(["eq", "gt", "not", "order", "limit"]);
const TODO_BIEN: Record<string, Respuesta> = { chats: ok([CHAT]), canales_meta: ok([{ id: "k-1" }]), conversaciones_meta: ok([CONVERSACION]) };

async function cargar<T>(archivo: string, cambios: Record<string, Respuesta> = {}, encendida = true) {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = encendida ? "1" : "0";
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = "0";
  const respuestas = { ...TODO_BIEN, ...cambios };
  const tablas: string[] = [];
  const filtros: unknown[][] = [];
  const from = (tabla: string) => {
    tablas.push(tabla);
    const cadena: object = new Proxy({}, {
      get: (_, paso) =>
        paso === "then"
          ? (listo: (r: unknown) => void) => listo(respuestas[tabla])
          : (...args: unknown[]) => {
              if (FILTRAN.has(paso)) filtros.push([tabla, paso, ...args]);
              return cadena;
            },
    });
    return cadena;
  };
  const supabase = { auth: { getUser: async () => ({ data: { user: { id: NEGOCIO } }, error: null }) }, rpc: sinFunciones, from };
  const sentry = sentryEspia();
  const nombres = espia<[{ userId: string }]>();
  const despues: Array<() => void> = [];
  const modulo = await cargarReal<T>(archivo, {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => supabase },
      "@sentry/nextjs": sentry,
      "@/lib/redes/nombres": { completarNombres: nombres },
      "next/server": { after: (f: () => void) => void despues.push(f) },
      "next/navigation": {},
      "@/lib/revalidate-session": {},
      "@/lib/wallet/sincronizar": {},
      "@/lib/rate-limit": {},
    },
  });
  return { modulo, tablas, filtros: () => filtros.filter(([tabla]) => tabla !== "chats"), sentry, nombres, despues };
}
const cargarLista = (cambios?: Record<string, Respuesta>, encendida?: boolean) => cargar<ModuloLista>("lib/chat-list-data.ts", cambios, encendida);
const cargarAcciones = (cambios?: Record<string, Respuesta>, encendida?: boolean) =>
  cargar<Acciones>("app/(marketplace)/chat/actions.ts", cambios, encendida);

test("la lista trae los chats de VICINO y, aparte, las conversaciones de Instagram y Messenger", async () => {
  const f = await cargarLista();
  const lista = await f.modulo.getChatList();
  assert.deepEqual(lista?.value.visibleChats.map((chat) => chat.id), ["c-1"]);
  assert.deepEqual(lista?.value.redes, { conversaciones: [CONVERSACION], error: false, porReconectar: [] });
  assert.equal(f.despues.length, 0, "ya se sabe como se llama: no hay nada que pedirle a Meta");
  assert.deepEqual(f.filtros(), [["canales_meta", "eq", "negocio_id", NEGOCIO], ...A_LA_VISTA]);
});

test("dice cuales hay que volver a conectar: las mismas que en «Mis redes» llevan ese boton", async () => {
  const cuenta = (plataforma: string, conexion?: string, estado = "activo") => ({ id: `k-${plataforma}`, plataforma, estado, conexion });
  const SE_CAYO: Array<[cuentas: object[], porReconectar: string[]]> = [
    [[cuenta("instagram", "reconectar"), cuenta("messenger", "bien")], ["instagram"]],
    [[cuenta("instagram", "falta_permiso"), cuenta("messenger", "reconectar")], ["instagram", "messenger"]],
    // Lo de estas no lo arregla volver a conectar: ahi manda la app de la red, el equipo, o la solto su tienda.
    [[cuenta("instagram", "mensajes_apagados"), cuenta("messenger", "reconectar", "pausado")], []],
    [[cuenta("instagram", "desconectada"), cuenta("messenger", "conectando")], []],
    // La base de antes de 20261228000000 no trae la columna.
    [[cuenta("instagram")], []],
  ];
  for (const [cuentas, porReconectar] of SE_CAYO) {
    const lista = await (await cargarLista({ canales_meta: ok(cuentas) })).modulo.getChatList();
    assert.deepEqual(lista?.value.redes, { conversaciones: [CONVERSACION], error: false, porReconectar }, JSON.stringify(cuentas));
  }
});

test("si falta el nombre de alguien, se pide despues de entregar la lista", async () => {
  const f = await cargarLista({ conversaciones_meta: ok([CONVERSACION, { ...CONVERSACION, id: "r-2", perfil_consultado_at: null }]) });
  await f.modulo.getChatList();
  assert.deepEqual([f.nombres.llamadas.length, f.despues.length], [0, 1]);
  f.despues[0]?.();
  assert.equal(f.nombres.llamadas[0]?.[0].userId, NEGOCIO);
});

test("si su lectura falla, los chats de VICINO siguen y el fallo se avisa", async () => {
  for (const tabla of ["canales_meta", "conversaciones_meta"]) {
    const f = await cargarLista({ [tabla]: CAIDA });
    const lista = await f.modulo.getChatList();
    assert.deepEqual(lista?.value.visibleChats.map((chat) => chat.id), ["c-1"]);
    assert.deepEqual(lista?.value.redes, { conversaciones: [], error: true });
    assert.deepEqual(f.sentry.captureException.llamadas.map(([, contexto]) => contexto), [{ tags: { surface: "chat", query: "chat_list_redes" } }]);
  }
});

test("sin cuentas conectadas, o con la bandeja apagada, la lista no las lleva", async () => {
  assert.equal((await (await cargarLista({ canales_meta: ok([]), conversaciones_meta: ok([]) })).modulo.getChatList())?.value.redes, null);
  const apagada = await cargarLista({}, false);
  assert.equal((await apagada.modulo.getChatList())?.value.redes, null);
  assert.deepEqual(apagada.tablas, ["chats"], "apagada no toca las tablas nuevas: pueden no existir todavia");
});

test("el globo suma los no leidos de Instagram y Messenger; si su lectura falla, cuenta los de VICINO", async () => {
  const bien = await cargarAcciones();
  assert.equal((await bien.modulo.getTotalUnreadChats()).count, 7);
  // La que se borro no tiene nada sin leer: aqui no hace falta quitarla.
  const sinLeer = A_LA_VISTA.toSpliced(1, 1, ["conversaciones_meta", "gt", "no_leidos", 0]);
  assert.deepEqual(bien.filtros(), sinLeer, "cuenta las que se pueden abrir desde la lista: otra dejaria el globo encendido");
  const f = await cargarAcciones({ conversaciones_meta: CAIDA });
  assert.deepEqual(await f.modulo.getTotalUnreadChats(), { userId: NEGOCIO, count: 2, error: null });
  assert.deepEqual(f.sentry.captureException.llamadas.map(([, contexto]) => contexto), [{ tags: { action: "getTotalUnreadChats", paso: "redes" } }]);
});

test("con la bandeja apagada el globo no toca las tablas nuevas", async () => {
  const f = await cargarAcciones({}, false);
  assert.equal((await f.modulo.getTotalUnreadChats()).count, 2);
  assert.deepEqual(f.tablas, ["chats", "chats"]);
});
