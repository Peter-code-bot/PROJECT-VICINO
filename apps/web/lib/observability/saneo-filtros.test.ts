import assert from "node:assert/strict";
import test from "node:test";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";
import { crearSanearFiltros, sanearFiltrosSupabase } from "./saneo-filtros";
import { REDACTADO, TODAS_LAS_COLUMNAS, sanitizeBodySupabase } from "./saneo-supabase";
import { sanearBreadcrumb, sanearEvento, sanearSpanEnviado } from "./saneo-ubicacion";

// Datos sinteticos: ninguna persona, documento ni universidad reales.
const UNIVERSIDAD = "Universidad Sintetica de Prueba";
/** Con formato de CURP y claves imposibles (ZZZZ, nacida en el extranjero): no es de nadie. */
const CURP_SINTETICA = ["ZZZZ", "000101", "X", "NE", "ZZZ", "0", "0"].join("");
const ID_FILA = "00000000-0000-4000-8000-000000000000";
/** Con la forma de un token de FCM (instancia:APA91b...) y relleno inventado: no es de ningun telefono. */
const TOKEN_PUSH = ["instancia-sintetica", `APA91b${"Z".repeat(64)}`].join(":");
/** Con la forma de un token de APNs (64 hexadecimales) e inventado: no es de ningun telefono. */
const TOKEN_APNS = "a1b2c3d4".repeat(8);
const TOKEN_APNS_DOS = "e5f6a7b8".repeat(8);
/** Con la forma del deviceLibraryIdentifier que Wallet pone en la ruta, inventado. */
const ID_DISPOSITIVO = "dispositivo-sintetico-wallet-0000";

// El mismo arnes que saneo-supabase.test.ts: la integracion real con un Sentry de mentira.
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
 * responde con error: cada llamada deja su db.body (span) y su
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

/**
 * Los FILTROS no pasan por sanitizeBody: la integracion los arma con la URL de
 * PostgREST (common.js, translateFiltersIntoMethods) y los manda en db.query
 * (span) y en contexts.supabase.query (error). En el servidor el span sale en
 * cada peticion (tracesSampleRate 1.0), no solo cuando algo falla.
 */
test("tacha el valor de los filtros sobre columnas de COLUMNAS_REDACTADAS y deja la columna y el operador", () => {
  const consulta = Object.freeze([
    "select(pass_id)",
    // Rutas del web service de Apple Wallet y lib/wallet/sincronizar.ts.
    `eq(device_library_identifier, ${ID_DISPOSITIVO})`,
    `eq(pass_id, ${ID_FILA})`,
    `in(push_token, (${TOKEN_APNS},${TOKEN_APNS_DOS}))`,
    // lib/university-data.ts: la universidad de la credencial aprobada.
    `eq(university_name, ${UNIVERSIDAD})`,
    "eq(status, approved)",
    // Una RPC por GET: PostgREST recibe p_email=persona.sintetica@... y la integracion lo parte por el primer punto.
    "filter(p_email, sintetica@correo.invalid)",
    // Sin dato, como el null del cuerpo: la comprobacion de nulos sirve para diagnosticar (verify-document.ts).
    "not(ai_analysis_raw, is.null)",
    "is(fcm_token, null)",
    "eq(push_token, )",
  ]);
  assert.deepEqual(sanearFiltrosSupabase(consulta), [
    "select(pass_id)",
    `eq(device_library_identifier, ${REDACTADO})`,
    `eq(pass_id, ${ID_FILA})`,
    `in(push_token, ${REDACTADO})`,
    `eq(university_name, ${REDACTADO})`,
    "eq(status, approved)",
    `filter(p_email, ${REDACTADO})`,
    "not(ai_analysis_raw, is.null)",
    "is(fcm_token, null)",
    "eq(push_token, )",
  ]);
});

test("el filtro no se escapa con la tabla delante, una ruta JSON, mayusculas o dentro de un arbol", () => {
  const fecha = "2026-12-06T00:00:00Z";
  const consulta = [
    // Un filtro sobre un recurso incrustado lleva la tabla delante.
    `eq(apple_device_registrations.device_library_identifier, ${ID_DISPOSITIVO})`,
    "eq(ai_analysis_raw->>nombre_en_documento, PERSONA SINTETICA)",
    // Con otra capitalizacion PostgREST falla, y el error lleva el filtro.
    `eq(Device_Library_Identifier, ${ID_DISPOSITIVO})`,
    `or(device_library_identifier.eq.${ID_DISPOSITIVO},pass_id.eq.${ID_FILA})`,
    `apple_device_registrations.or(push_token.in.(${TOKEN_APNS}))`,
    `not.or(fcm_token.eq.${TOKEN_PUSH})`,
    `or(apple_device_registrations.push_token.eq.${TOKEN_APNS})`,
    "or(ai_analysis_raw->>nombre_en_documento.eq.PERSONA SINTETICA)",
    // and=(...) no pasa por la rama de or(): la integracion se come la primera
    // columna y la deja en "filter", asi que no se puede saber cual era.
    `filter(and, eq.${ID_DISPOSITIVO},pass_id.eq.${ID_FILA}))`,
    // Los arboles sin columnas redactadas se quedan (la paginacion de app/(marketplace)/actions.ts).
    "or(status.is.null,status.eq.pending)",
    `or(created_at.lt.${fecha},and(created_at.eq.${fecha},id.lt.${ID_FILA}))`,
  ];
  assert.deepEqual(sanearFiltrosSupabase(consulta), [
    `eq(apple_device_registrations.device_library_identifier, ${REDACTADO})`,
    `eq(ai_analysis_raw->>nombre_en_documento, ${REDACTADO})`,
    `eq(Device_Library_Identifier, ${REDACTADO})`,
    `or(${REDACTADO})`,
    `apple_device_registrations.or(${REDACTADO})`,
    `not.or(${REDACTADO})`,
    `or(${REDACTADO})`,
    `or(${REDACTADO})`,
    `filter(and, ${REDACTADO})`,
    "or(status.is.null,status.eq.pending)",
    `or(created_at.lt.${fecha},and(created_at.eq.${fecha},id.lt.${ID_FILA}))`,
  ]);
});

test("sin nada que tachar devuelve la misma lista, y las reglas de ubicacion y del panel siguen", () => {
  const limpia = Object.freeze(["select(id)", `eq(id, ${ID_FILA})`, "eq(constructor, x)", "eq(__proto__, y)"]);
  assert.equal(sanearFiltrosSupabase(limpia), limpia);
  assert.equal(sanearFiltrosSupabase(limpia, { tabla: "constructor" }), limpia);
  assert.equal(sanearFiltrosSupabase("no es lista"), "no es lista");
  assert.deepEqual(sanearFiltrosSupabase(["gte(ubicacion_lat, 19.0414)"]), [`gte(ubicacion_lat, ${REDACTADO})`]);
  assert.deepEqual(sanearFiltrosSupabase(["ilike(email, %buscada%)"], { todos: true }), [`ilike(email, ${REDACTADO})`]);
});

test("una tabla con TODAS_LAS_COLUMNAS pierde el valor de todos sus filtros cuando se sabe la tabla", () => {
  const sanear = crearSanearFiltros({ lectura_ocr_sintetica: TODAS_LAS_COLUMNAS, otra_tabla_sintetica: ["curp"] });
  // En el span la integracion pone la tabla en db.table.
  assert.deepEqual(sanear([`eq(user_id, ${ID_FILA})`, "eq(curp_valida, true)", "select(id)", "filter(limit, )"], { tabla: "lectura_ocr_sintetica" }), [
    `eq(user_id, ${REDACTADO})`,
    `eq(curp_valida, ${REDACTADO})`,
    "select(id)",
    "filter(limit, )",
  ]);
  // Otra tabla no hereda la regla de tabla entera; los nombres de columna cuentan en cualquiera.
  assert.deepEqual(sanear([`eq(user_id, ${ID_FILA})`, `eq(curp, ${CURP_SINTETICA})`], { tabla: "products_services" }), [
    `eq(user_id, ${ID_FILA})`,
    `eq(curp, ${REDACTADO})`,
  ]);
  // El error no trae la tabla: solo cuentan los nombres de columna.
  assert.deepEqual(sanear([`eq(curp, ${CURP_SINTETICA})`, `eq(user_id, ${ID_FILA})`]), [`eq(curp, ${REDACTADO})`, `eq(user_id, ${ID_FILA})`]);
});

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
 * Las consultas de Apple Wallet tal como las hacen las rutas del web service y
 * lib/wallet/sincronizar.ts, por la integracion real. Lo que llega a Sentry es
 * lo que dejan beforeSendTransaction y beforeSend (sanearEvento).
 */
test("la integracion real manda los filtros de Apple Wallet sin el dispositivo ni los tokens", async () => {
  await conIntegracionReal(async (cliente, grabacion) => {
    // devices/[deviceId]/registrations/[passTypeId]/route.ts:37: la ruta sin Authorization.
    await cliente.from("apple_device_registrations").select("pass_id").eq("device_library_identifier", ID_DISPOSITIVO);
    // .../[serial]/route.ts:48, :58 y :93.
    await cliente
      .from("apple_device_registrations")
      .select("push_token")
      .eq("device_library_identifier", ID_DISPOSITIVO)
      .eq("pass_id", ID_FILA)
      .maybeSingle();
    await cliente
      .from("apple_device_registrations")
      .update({ push_token: TOKEN_APNS })
      .eq("device_library_identifier", ID_DISPOSITIVO)
      .eq("pass_id", ID_FILA);
    await cliente.from("apple_device_registrations").delete().eq("device_library_identifier", ID_DISPOSITIVO).eq("pass_id", ID_FILA);
    // lib/wallet/sincronizar.ts:151: los tokens que APNs dio por invalidos.
    await cliente.from("apple_device_registrations").delete().eq("pass_id", ID_FILA).in("push_token", [TOKEN_APNS, TOKEN_APNS_DOS]);
    assert.equal(grabacion.spans.length, 5);
    assert.equal(grabacion.contextos.length, 5);
    // Sin saneo viajan tal cual: si la integracion dejara de mandarlos, esta prueba ya no probaria nada.
    assert.ok(JSON.stringify(grabacion).includes(ID_DISPOSITIVO));

    const esperados = [
      ["select(pass_id)", `eq(device_library_identifier, ${REDACTADO})`],
      ["select(push_token)", `eq(device_library_identifier, ${REDACTADO})`, `eq(pass_id, ${ID_FILA})`],
      [`eq(device_library_identifier, ${REDACTADO})`, `eq(pass_id, ${ID_FILA})`],
      [`eq(device_library_identifier, ${REDACTADO})`, `eq(pass_id, ${ID_FILA})`],
      [`eq(pass_id, ${ID_FILA})`, `in(push_token, ${REDACTADO})`],
    ];
    const llegan = filtrosQueLlegan(grabacion);
    assert.deepEqual(llegan.spans, esperados);
    assert.deepEqual(llegan.errores, esperados);
    for (const huella of [ID_DISPOSITIVO, TOKEN_APNS, TOKEN_APNS_DOS]) assert.ok(!llegan.todo.includes(huella), `quedo ${huella}`);
  });
});

/** lib/university-data.ts filtra por la universidad de la credencial aprobada en cada visita al modo campus. */
test("la integracion real manda el filtro por universidad sin la universidad", async () => {
  await conIntegracionReal(async (cliente, grabacion) => {
    await cliente.from("seller_verification").select("user_id").eq("university_name", UNIVERSIDAD).eq("status", "approved");
    const llegan = filtrosQueLlegan(grabacion);
    const esperado = [["select(user_id)", `eq(university_name, ${REDACTADO})`, "eq(status, approved)"]];
    assert.deepEqual(llegan.spans, esperado);
    assert.deepEqual(llegan.errores, esperado);
    assert.ok(!llegan.todo.includes(UNIVERSIDAD));
  });
});

/** beforeSendSpan (spans sueltos) y beforeBreadcrumb (las migas de la integracion) aplican la misma regla. */
test("un span suelto y una miga de la integracion tambien pierden el valor de los filtros", () => {
  const span = sanearSpanEnviado({
    description: "from(apple_device_registrations)",
    data: {
      "db.table": "apple_device_registrations",
      "db.query": ["select(pass_id)", `eq(device_library_identifier, ${ID_DISPOSITIVO})`],
    },
  });
  assert.deepEqual(span.data["db.query"], ["select(pass_id)", `eq(device_library_identifier, ${REDACTADO})`]);

  const miga = sanearBreadcrumb({
    type: "supabase",
    category: "db.delete",
    message: "from(apple_device_registrations)",
    data: { query: [`eq(pass_id, ${ID_FILA})`, `in(push_token, (${TOKEN_APNS},${TOKEN_APNS_DOS}))`] },
  });
  assert.deepEqual(miga?.data.query, [`eq(pass_id, ${ID_FILA})`, `in(push_token, ${REDACTADO})`]);
});
