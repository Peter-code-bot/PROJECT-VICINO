import assert from "node:assert/strict";
import test from "node:test";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";
import { REDACTADO, sanearConsultaPostgrest } from "./saneo-coordenadas";
import { sanearFiltrosSupabase } from "./saneo-filtros";
import { sanitizeBodySupabase } from "./saneo-supabase";
import { sanearBreadcrumb, sanearEvento, sanearSpanEnviado } from "./saneo-ubicacion";

/**
 * Con la bandeja unificada (chat multicuentas) encendida, el navegador de una
 * cuenta A tambien consulta como otra cuenta B guardada en el mismo telefono, y
 * esos filtros llevan el id de B y los de sus chats. En Sentry quedarian dentro
 * de la sesion de A y unirian dos cuentas de la misma persona. Solo con el
 * interruptor encendido un UUID sale de los filtros; apagado, se queda como lo
 * deja saneo-filtros.test.ts, porque diagnostica.
 */

const INTERRUPTOR = "NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA";

// Datos sinteticos: ningun id es de una cuenta ni de un chat reales.
const ID_CUENTA_B = "0b0b0b0b-0000-4000-8000-00000000000b";
const ID_CHAT = "c0c0c0c0-0000-4000-8000-00000000000c";
const ID_CHAT_DOS = "c0c0c0c0-0000-4000-8000-0000000000c2";
const ID_EN_MAYUSCULAS = "C0C0C0C0-0000-4000-8000-0000000000CA";
/** 8-4-4-4-11: le falta un digito para ser un UUID. */
const CASI_UUID = "0b0b0b0b-0000-4000-8000-00000000000";
const FECHA = "2026-12-06T00:00:00Z";
const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i;

function ponerInterruptor(valor: string | undefined): void {
  if (valor === undefined) Reflect.deleteProperty(process.env, INTERRUPTOR);
  else process.env[INTERRUPTOR] = valor;
}

/** Corre la prueba con el interruptor en `valor` (undefined: sin definir) y lo deja como estaba. */
async function conInterruptor(valor: string | undefined, prueba: () => void | Promise<void>): Promise<void> {
  const previo = process.env[INTERRUPTOR];
  ponerInterruptor(valor);
  try {
    await prueba();
  } finally {
    ponerInterruptor(previo);
  }
}

/** Cualquier valor que no sea "1" deja el interruptor apagado. */
const APAGADO: readonly (string | undefined)[] = [undefined, "0", "true", "1 ", ""];

type Caso = readonly [entrada: string, conBandeja: string, sinBandeja: string];

/** Igual con el interruptor encendido o apagado. */
function igual(entrada: string): Caso {
  return [entrada, entrada, entrada];
}

/** Con la bandeja sale; sin ella se queda, como en saneo-filtros.test.ts. */
function sinBandejaSeQueda(entrada: string, conBandeja: string): Caso {
  return [entrada, conBandeja, entrada];
}

/** Las entradas de db.query como las arma @supabase/sentry-js-integration 0.3.0 (translateFiltersIntoMethods). */
const CASOS: readonly Caso[] = [
  // El valor sale; la columna y el operador se quedan.
  sinBandejaSeQueda(`eq(buyer_id, ${ID_CUENTA_B})`, `eq(buyer_id, ${REDACTADO})`),
  sinBandejaSeQueda(`neq(sender_id, ${ID_EN_MAYUSCULAS})`, `neq(sender_id, ${REDACTADO})`),
  sinBandejaSeQueda(`in(conversation_id, (${ID_CHAT},${ID_CHAT_DOS}))`, `in(conversation_id, ${REDACTADO})`),
  sinBandejaSeQueda(`contains(participantes, {${ID_CUENTA_B}})`, `contains(participantes, ${REDACTADO})`),
  sinBandejaSeQueda(`like(referencia, *${ID_CHAT}*)`, `like(referencia, ${REDACTADO})`),
  sinBandejaSeQueda(`eq(metadata->>cuenta_id, ${ID_CUENTA_B})`, `eq(metadata->>cuenta_id, ${REDACTADO})`),
  sinBandejaSeQueda(`eq(buyer_id, "${ID_CUENTA_B}")`, `eq(buyer_id, ${REDACTADO})`),
  sinBandejaSeQueda(`not(seller_id, eq.${ID_CUENTA_B})`, `not(seller_id, ${REDACTADO})`),
  // Pegado a mas hexadecimales tambien cuenta: mas vale tachar de mas.
  sinBandejaSeQueda(`eq(referencia, ab${ID_CHAT}0)`, `eq(referencia, ${REDACTADO})`),
  // Un arbol pierde su valor entero, como con una ubicacion; basta una hoja con UUID.
  sinBandejaSeQueda(`or(buyer_id.eq.${ID_CUENTA_B},seller_id.eq.${ID_CUENTA_B})`, `or(${REDACTADO})`),
  sinBandejaSeQueda(`or(status.eq.activa,and(last_message_at.lt.${FECHA},id.lt.${ID_CHAT}))`, `or(${REDACTADO})`),
  sinBandejaSeQueda(`conversations.or(buyer_id.eq.${ID_CUENTA_B})`, `conversations.or(${REDACTADO})`),
  // El and=(...) mutilado que documenta saneo-coordenadas.ts ya salia siempre.
  [`filter(and, eq.${ID_CUENTA_B},seller_id.eq.${ID_CUENTA_B}))`, `filter(and, ${REDACTADO})`, `filter(and, ${REDACTADO})`],
  // Sin parentesis.
  sinBandejaSeQueda(`buyer_id=eq.${ID_CUENTA_B}`, REDACTADO),
  sinBandejaSeQueda(ID_CHAT, REDACTADO),
  // Un UUID fuera del valor (la integracion no lo arma asi): sale el filtro entero.
  sinBandejaSeQueda(`eq(metadata->${ID_CHAT}->>leido, true)`, REDACTADO),
  sinBandejaSeQueda(`${ID_CHAT}.or(status.eq.activa)`, REDACTADO),
  // Sin UUID nada cambia.
  igual("select(id,buyer_id,seller_id,last_message_at)"),
  igual("eq(status, activa)"),
  igual("is(read_at, null)"),
  igual("not(deleted_at, is.null)"),
  igual("filter(order, desc)"),
  igual("filter(limit, )"),
  igual(`lt(last_message_at, ${FECHA})`),
  igual(`eq(id, ${CASI_UUID})`),
  igual(`or(id.eq.${CASI_UUID},id.eq.${CASI_UUID})`),
];

const ENTRADAS = Object.freeze(CASOS.map(([entrada]) => entrada));
const CON_BANDEJA = CASOS.map(([, conBandeja]) => conBandeja);
const SIN_BANDEJA = CASOS.map(([, , sinBandeja]) => sinBandeja);
/**
 * sanearFiltrosSupabase (saneo-filtros.ts, de master) aplica ademas las reglas
 * de columnas del cuerpo: "metadata" esta en COLUMNAS_REDACTADAS, asi que un
 * filtro sobre una ruta suya pierde el valor aun con la bandeja apagada.
 */
const SIN_BANDEJA_FILTROS = SIN_BANDEJA.map((filtro) =>
  filtro.startsWith("eq(metadata->") ? filtro.replace(/, [^,]*\)$/, `, ${REDACTADO})`) : filtro,
);

test("con la bandeja encendida, un UUID en un filtro sale como una coordenada", async () => {
  await conInterruptor("1", () => {
    assert.deepEqual(sanearConsultaPostgrest(ENTRADAS), CON_BANDEJA);
    assert.deepEqual(sanearFiltrosSupabase(ENTRADAS), CON_BANDEJA);
    for (const filtro of sanearConsultaPostgrest(ENTRADAS) as string[]) {
      if (!filtro.startsWith("select(")) assert.doesNotMatch(filtro, UUID);
    }
  });
});

test("con la bandeja apagada o sin definir, los filtros salen como antes", async () => {
  for (const valor of APAGADO) {
    await conInterruptor(valor, () => {
      assert.deepEqual(sanearConsultaPostgrest(ENTRADAS), SIN_BANDEJA, `interruptor ${String(valor)}`);
      assert.deepEqual(sanearFiltrosSupabase(ENTRADAS), SIN_BANDEJA_FILTROS, `interruptor ${String(valor)}`);
    });
  }
});

/**
 * En un runtime sin process (sin el polyfill de Next) leer el interruptor
 * lanza. Si Next sustituyo el valor al compilar no se lee nada; si no, la
 * bandeja cuenta como apagada y el gancho de Sentry no lanza.
 */
test("si el entorno no se deja leer, la bandeja cuenta como apagada y nada lanza", () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "env");
  assert.ok(descriptor);
  Object.defineProperty(process, "env", {
    configurable: true,
    get() {
      throw new Error("sin entorno");
    },
  });
  try {
    assert.deepEqual(sanearConsultaPostgrest(ENTRADAS), SIN_BANDEJA);
  } finally {
    Object.defineProperty(process, "env", descriptor);
  }
});

test("sin UUID que tachar devuelve la misma lista con la bandeja encendida", async () => {
  await conInterruptor("1", () => {
    const limpia = Object.freeze(["select(id)", "eq(status, activa)", "is(read_at, null)", `eq(id, ${CASI_UUID})`]);
    assert.equal(sanearConsultaPostgrest(limpia), limpia);
    assert.equal(sanearFiltrosSupabase(limpia), limpia);
  });
});

/** Los ids que saneo-filtros.test.ts deja a proposito salen solo con la bandeja encendida. */
test("las reglas de saneo-filtros siguen y, con la bandeja, tambien salen los ids que dejaban", async () => {
  const consulta = Object.freeze([
    "select(pass_id)",
    "eq(device_library_identifier, dispositivo-sintetico-wallet-0000)",
    `eq(pass_id, ${ID_CHAT})`,
    `or(created_at.lt.${FECHA},and(created_at.eq.${FECHA},id.lt.${ID_CHAT}))`,
    `eq(id, ${ID_CHAT})`,
    "gte(ubicacion_lat, 19.0414)",
  ]);
  const siempre = ["select(pass_id)", `eq(device_library_identifier, ${REDACTADO})`];
  await conInterruptor("1", () => {
    assert.deepEqual(sanearFiltrosSupabase(consulta), [
      ...siempre,
      `eq(pass_id, ${REDACTADO})`,
      `or(${REDACTADO})`,
      `eq(id, ${REDACTADO})`,
      `gte(ubicacion_lat, ${REDACTADO})`,
    ]);
    // En el panel de admin ya salia todo; con la bandeja no cambia.
    assert.deepEqual(sanearFiltrosSupabase([`eq(id, ${ID_CHAT})`, "filter(limit, )"], { todos: true }), [
      `eq(id, ${REDACTADO})`,
      "filter(limit, )",
    ]);
  });
  await conInterruptor(undefined, () => {
    assert.deepEqual(sanearFiltrosSupabase(consulta), [
      ...siempre,
      `eq(pass_id, ${ID_CHAT})`,
      `or(created_at.lt.${FECHA},and(created_at.eq.${FECHA},id.lt.${ID_CHAT}))`,
      `eq(id, ${ID_CHAT})`,
      `gte(ubicacion_lat, ${REDACTADO})`,
    ]);
  });
});

// El mismo arnes que saneo-filtros.test.ts: la integracion real con un Sentry de mentira.
type Grabacion = { spans: (Record<string, unknown> | undefined)[]; contextos: (Record<string, unknown> | undefined)[] };

function crearClienteSintetico(fetchFalso: typeof fetch) {
  return createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
}
type ClienteSintetico = ReturnType<typeof crearClienteSintetico>;

/**
 * La integracion real 0.3.0 con un Sentry de mentira y un PostgREST que siempre
 * responde con error: cada llamada deja su db.query (span) y su
 * contexts.supabase (error). Sin red.
 */
async function conIntegracionReal(prueba: (cliente: ClienteSintetico, grabacion: Grabacion) => Promise<void>) {
  const grabacion: Grabacion = { spans: [], contextos: [] };
  const sentryFalso = {
    startInactiveSpan(opciones: { attributes?: Record<string, unknown> }) {
      grabacion.spans.push(opciones.attributes);
      return { setAttribute() {}, setStatus() {}, end() {} };
    },
    captureException(_error: unknown, contexto?: { contexts?: Record<string, unknown> }) {
      grabacion.contextos.push(contexto?.contexts);
    },
    addBreadcrumb() {},
    SEMANTIC_ATTRIBUTE_SENTRY_OP: "sentry.op",
    SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: "sentry.origin",
  };
  const integracion = supabaseIntegration(SupabaseClient, sentryFalso, {
    tracing: true,
    breadcrumbs: false,
    errors: true,
    sanitizeBody: sanitizeBodySupabase,
  }) as { setupOnce: () => void; _restore?: () => void };
  integracion.setupOnce();
  try {
    const fetchFalso: typeof fetch = async () =>
      new Response(JSON.stringify({ code: "P0001", message: "sintetico", details: "sintetico", hint: null }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    await prueba(crearClienteSintetico(fetchFalso), grabacion);
  } finally {
    integracion._restore?.();
  }
}

type SpanSaneado = { data?: Record<string, unknown> };

/** db.query de cada span y contexts.supabase.query de cada error, despues de sanearEvento. */
function filtrosQueLlegan(grabacion: Grabacion) {
  const transaccion = sanearEvento({ type: "transaction", spans: grabacion.spans.map((data): SpanSaneado => ({ data })) });
  const errores = grabacion.contextos.map((contexts) => sanearEvento({ contexts }));
  return {
    spans: transaccion.spans.map((span) => span.data?.["db.query"]),
    errores: errores.map((evento) => (evento.contexts?.supabase as { query?: unknown } | undefined)?.query),
    todo: JSON.stringify({ transaccion, errores }),
  };
}

/**
 * Lo que la bandeja pide como la cuenta B, con las consultas de la rama del chat
 * multicuentas (lib/chat/lista-core.ts, nucleos/no-leidos.ts y
 * nucleos/anteriores.ts), mas una con lista, distinto y nulo.
 */
async function consultarComoOtraCuenta(cliente: ClienteSintetico, grabacion: Grabacion): Promise<void> {
  await cliente.from("chats").select("id").or(`comprador_id.eq.${ID_CUENTA_B},vendedor_id.eq.${ID_CUENTA_B}`);
  await cliente.from("chats").select("no_leidos_comprador").eq("comprador_id", ID_CUENTA_B);
  await cliente.from("messages").select("id").eq("chat_id", ID_CHAT).lt("created_at", FECHA);
  await cliente.from("messages").select("id").in("chat_id", [ID_CHAT, ID_CHAT_DOS]).neq("autor_id", ID_CUENTA_B).is("leido_at", null);
  assert.equal(grabacion.spans.length, 4);
  assert.equal(grabacion.contextos.length, 4);
  // Sin saneo viajan tal cual: si la integracion dejara de mandarlos, esta prueba ya no probaria nada.
  assert.ok(JSON.stringify(grabacion).includes(ID_CUENTA_B));
}

test("con la bandeja encendida, la integracion real manda las consultas de otra cuenta sin sus ids", async () => {
  await conInterruptor("1", () =>
    conIntegracionReal(async (cliente, grabacion) => {
      await consultarComoOtraCuenta(cliente, grabacion);
      const esperados = [
        ["select(id)", `or(${REDACTADO})`],
        ["select(no_leidos_comprador)", `eq(comprador_id, ${REDACTADO})`],
        ["select(id)", `eq(chat_id, ${REDACTADO})`, `lt(created_at, ${FECHA})`],
        ["select(id)", `in(chat_id, ${REDACTADO})`, `neq(autor_id, ${REDACTADO})`, "is(leido_at, null)"],
      ];
      const llegan = filtrosQueLlegan(grabacion);
      assert.deepEqual(llegan.spans, esperados);
      assert.deepEqual(llegan.errores, esperados);
      assert.doesNotMatch(llegan.todo, UUID);
    }),
  );
});

test("con la bandeja apagada, la integracion real manda los ids como antes", async () => {
  await conInterruptor(undefined, () =>
    conIntegracionReal(async (cliente, grabacion) => {
      await consultarComoOtraCuenta(cliente, grabacion);
      const esperados = [
        ["select(id)", `or(comprador_id.eq.${ID_CUENTA_B},vendedor_id.eq.${ID_CUENTA_B})`],
        ["select(no_leidos_comprador)", `eq(comprador_id, ${ID_CUENTA_B})`],
        ["select(id)", `eq(chat_id, ${ID_CHAT})`, `lt(created_at, ${FECHA})`],
        ["select(id)", `in(chat_id, (${ID_CHAT},${ID_CHAT_DOS}))`, `neq(autor_id, ${ID_CUENTA_B})`, "is(leido_at, null)"],
      ];
      const llegan = filtrosQueLlegan(grabacion);
      assert.deepEqual(llegan.spans, esperados);
      assert.deepEqual(llegan.errores, esperados);
    }),
  );
});

/** beforeSendSpan (spans sueltos) y beforeBreadcrumb (las migas de la integracion) aplican la misma regla. */
test("con la bandeja encendida, un span suelto y una miga de la integracion tambien pierden los ids", async () => {
  const span = {
    description: "from(messages)",
    data: { "db.table": "messages", "db.query": ["select(id)", `eq(conversation_id, ${ID_CHAT})`] },
  };
  const miga = {
    type: "supabase",
    category: "db.select",
    message: "from(conversations)",
    data: { query: ["select(id)", `or(buyer_id.eq.${ID_CUENTA_B},seller_id.eq.${ID_CUENTA_B})`] },
  };
  await conInterruptor("1", () => {
    assert.deepEqual(sanearSpanEnviado(span).data["db.query"], ["select(id)", `eq(conversation_id, ${REDACTADO})`]);
    assert.deepEqual(sanearBreadcrumb(miga)?.data.query, ["select(id)", `or(${REDACTADO})`]);
  });
  await conInterruptor(undefined, () => {
    assert.deepEqual(sanearSpanEnviado(span).data["db.query"], span.data["db.query"]);
    assert.deepEqual(sanearBreadcrumb(miga)?.data.query, miga.data.query);
  });
});
