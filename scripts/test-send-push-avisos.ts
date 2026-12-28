/**
 * send-push: que dice cada aviso, globo real, a que telefonos se avisa y que pasa
 * con los tokens que FCM ya no conoce. Sin red: FCM, Google y la base son falsos.
 *
 *   pnpm exec tsx --test scripts/test-send-push-avisos.ts
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { destinoSeguro } from "../apps/web/lib/auth/destino-seguro.ts";
import { CLAVES_NOTIFICACION, esClaveNotificacion } from "../apps/web/lib/notificaciones/claves.ts";
import { getNotificationHref, rutaDeAvisoDePago } from "../apps/web/lib/notificaciones/destino.ts";
import { nombreSinCorreo } from "../packages/shared/src/validators/profile.ts";
import {
  AVISOS_DE_LA_CAMPANA,
  CITA_EN_EL_CHAT,
  CITA_EN_EL_CHAT_ANTES,
  avisarTelefonos,
  construirAps,
  contarNoLeidos,
  esTokenMuerto,
  interruptorDelMensaje,
  leerTelefonos,
  soltarTokenMuerto,
  yaSuenaPorOtroLado,
} from "../supabase/functions/send-push/avisos.ts";
import { nombrePublico } from "../supabase/functions/send-push/textos.ts";

const require = createRequire(import.meta.url);
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("tsx")] }));

// Base de datos falsa: registra lo que se le pide y devuelve lo que diga cada tabla.
type Resp = { data?: unknown; error?: unknown; count?: number | null };
/** Si quien recibe quiere el aviso de ese interruptor. */
type Quiere = (interruptor: string) => boolean;
function dbFalsa(respuestas: Record<string, Resp | ((filtros: string[]) => Resp)>) {
  const llamadas: { tabla: string; filtros: string[] }[] = [];
  return {
    llamadas,
    preguntas: [] as { p_user_id: string; p_tipo: string }[],
    quiere: (() => true) as Quiere,
    async rpc(this: { preguntas: unknown[]; quiere: Quiere }, nombre: string, args: { p_tipo: string }) {
      assert.equal(nombre, "acepta_notificacion");
      this.preguntas.push(args);
      return { data: this.quiere(args.p_tipo), error: null };
    },
    from(tabla: string) {
      const filtros: string[] = [];
      llamadas.push({ tabla, filtros });
      const clave = () => {
        if (tabla !== "chats" || filtros.some((f) => f.startsWith("id="))) return tabla;
        if (filtros.some((f) => f.startsWith("o:"))) return "chats:pareja";
        return filtros.some((f) => f.startsWith("comprador_id")) ? "chats:comprador" : "chats:vendedor";
      };
      const b: Record<string, unknown> = {};
      for (const m of ["select", "single", "maybeSingle", "abortSignal"]) b[m] = (..._: unknown[]) => b;
      b.neq = (col: string, val: unknown) => { filtros.push(`${col}!=${String(val)}`); return b; };
      b.or = (cuales: string) => { filtros.push(`o:${cuales}`); return b; };
      b.delete = () => { filtros.push("borrar"); return b; };
      b.order = (col: string, { ascending }: { ascending: boolean }) => { filtros.push(`${col} ${ascending ? "asc" : "desc"}`); return b; };
      b.not = (col: string, op: string, val: unknown) => { filtros.push(`${col} not ${op} ${String(val)}`); return b; };
      b.limit = (filas: number) => { filtros.push(`${filas} filas`); return b; };
      b.eq = (col: string, val: unknown) => { filtros.push(`${col}=${String(val)}`); return b; };
      b.gt = (col: string, val: unknown) => { filtros.push(`${col}>${String(val)}`); return b; };
      b.then = (ok: (r: Resp) => unknown, ko: (e: unknown) => unknown) => {
        const r = respuestas[clave()];
        const valor = typeof r === "function" ? r(filtros) : r ?? {};
        return Promise.resolve(valor).then(ok, ko);
      };
      return b;
    },
  };
}

const FCM_UNREGISTERED = JSON.stringify({
  error: {
    code: 404,
    message: "Requested entity was not found.",
    status: "NOT_FOUND",
    details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }],
  },
});

test("esTokenMuerto: solo 404 con UNREGISTERED", () => {
  assert.equal(esTokenMuerto(404, FCM_UNREGISTERED), true);
  assert.equal(esTokenMuerto(404, JSON.stringify({ error: { code: 404 } })), false, "404 sin details");
  assert.equal(esTokenMuerto(400, JSON.stringify({ error: { details: [{ errorCode: "INVALID_ARGUMENT" }] } })), false);
  assert.equal(esTokenMuerto(403, JSON.stringify({ error: { details: [{ errorCode: "SENDER_ID_MISMATCH" }] } })), false);
  assert.equal(esTokenMuerto(500, FCM_UNREGISTERED), false, "un 500 nunca suelta el token");
  assert.equal(esTokenMuerto(404, "<html>Not Found</html>"), false, "cuerpo no JSON");
  assert.equal(esTokenMuerto(404, ""), false, "cuerpo vacio");
});

test("contarNoLeidos: notificaciones + comprador + vendedor + lo que le escriben de otras redes", async () => {
  const db = dbFalsa({
    notifications: { count: 2 },
    "chats:comprador": { data: [{ no_leidos_comprador: 1 }] },
    "chats:vendedor": { data: [{ no_leidos_vendedor: 3 }, { no_leidos_vendedor: 1 }] },
    conversaciones_whatsapp: { data: [{ no_leidos: 10 }, { no_leidos: 20 }] },
    conversaciones_meta: { data: [{ no_leidos: 100 }] },
  });
  assert.equal(await contarNoLeidos(db, "u1"), 137);
  assert.deepEqual(db.llamadas.filter((l) => l.tabla !== "chats"), [
    { tabla: "notifications", filtros: ["user_id=u1", "leida=false", "tipo!=message"] },
    { tabla: "conversaciones_whatsapp", filtros: ["negocio_id=u1", "no_leidos>0"] },
    { tabla: "conversaciones_meta", filtros: ["negocio_id=u1", "no_leidos>0"] },
  ]);
});

test("contarNoLeidos: sin filas da 0 y los null cuentan 0", async () => {
  const db = dbFalsa({
    notifications: { count: null },
    "chats:comprador": { data: [{ no_leidos_comprador: null }] },
    "chats:vendedor": { data: [] },
  });
  assert.equal(await contarNoLeidos(db, "u1"), 0);
});

test("contarNoLeidos: un error en cualquier consulta da null", async () => {
  for (const rota of ["notifications", "chats:comprador", "chats:vendedor", "conversaciones_whatsapp", "conversaciones_meta"]) {
    const base: Record<string, Resp> = {
      notifications: { count: 1 },
      "chats:comprador": { data: [] },
      "chats:vendedor": { data: [] },
    };
    base[rota] = { error: { message: "boom" } };
    assert.equal(await contarNoLeidos(dbFalsa(base), "u1"), null, rota);
  }
});

// Que diga lo mismo que el globo de la app se comprueba en scripts/test-chats-por-paginas-sql.ts.
test("contarNoLeidos: cuenta los chats que se ven en la lista de esa persona", async () => {
  const db = dbFalsa({ notifications: { count: 0 }, "chats:comprador": { data: [] }, "chats:vendedor": { data: [] } });
  await contarNoLeidos(db, "u1");
  assert.deepEqual(db.llamadas.filter((l) => l.tabla === "chats").map((l) => l.filtros), [
    ["comprador_id=u1", "oculto_para_comprador not is true"],
    ["vendedor_id=u1", "oculto_para_vendedor not is true"],
  ]);
});

test("construirAps: badge null omite la clave; numeros se recortan", () => {
  const sin = construirAps("T", "C", null);
  assert.equal("badge" in sin, false);
  assert.deepEqual(sin, { alert: { title: "T", body: "C" }, sound: "default", "content-available": 1 });
  assert.equal(construirAps("T", "C", 7).badge, 7);
  assert.equal(construirAps("T", "C", -1).badge, 0);
  assert.equal(construirAps("T", "C", 3.7).badge, 3);
  assert.equal("badge" in construirAps("T", "C", Number.NaN), false);
});

test("soltarTokenMuerto: quita ese telefono y solo si sigue siendo de la cuenta", async () => {
  const db = dbFalsa({ dispositivos_push: { data: [{ token: "tok-A" }] } });
  const r = await soltarTokenMuerto(db, "u1", "tok-A");
  assert.deepEqual(r, { ok: true, filas: 1 });
  assert.deepEqual(db.llamadas, [{ tabla: "dispositivos_push", filtros: ["borrar", "user_id=u1", "token=tok-A"] }]);
});

test("soltarTokenMuerto: si ya no estaba = 0 filas; error = fallo, no exito", async () => {
  assert.deepEqual(await soltarTokenMuerto(dbFalsa({ dispositivos_push: { data: [] } }), "u1", "viejo"), { ok: true, filas: 0 });
  const r = await soltarTokenMuerto(dbFalsa({ dispositivos_push: { error: { code: "42501" } } }), "u1", "tok");
  assert.equal(r.ok, false);
});

test("leerTelefonos: los de la cuenta, del mas reciente al mas viejo y con tope", async () => {
  const db = dbFalsa({ dispositivos_push: { data: [{ token: "t2" }, { token: "t1" }] } });
  assert.deepEqual(await leerTelefonos(db, "u1"), ["t2", "t1"]);
  assert.deepEqual(db.llamadas, [{ tabla: "dispositivos_push", filtros: ["user_id=u1", "registrado_en desc", "10 filas"] }]);
});

test("leerTelefonos: no poder leerlos es un error, no una cuenta sin telefonos", async () => {
  await assert.rejects(leerTelefonos(dbFalsa({ dispositivos_push: { error: { code: "42P01" } } }), "u1"), /42P01/);
});

test("avisarTelefonos: lo que falla en un telefono no frena a los demas", async () => {
  const db = dbFalsa({ dispositivos_push: { data: [{ token: "t-muerto" }] } });
  const respuestas: Record<string, () => Response> = {
    "t-roto": () => { throw new TypeError("sin red"); },
    "t-500": () => new Response("<html>", { status: 500 }),
    "t-muerto": () => new Response(FCM_UNREGISTERED, { status: 404 }),
    "t-bien": () => new Response("{}"),
  };
  const envios = await avisarTelefonos(db, "u1", Object.keys(respuestas), async (token) => respuestas[token]());
  assert.deepEqual(envios, ["fallo", "fallo", "quitado", "enviado"]);
  assert.deepEqual(db.llamadas.map((l) => l.filtros), [["borrar", "user_id=u1", "token=t-muerto"]]);
});

test("avisarTelefonos: un token muerto que no se pudo quitar cuenta como fallo", async () => {
  const db = dbFalsa({ dispositivos_push: { error: { code: "42501" } } });
  const envios = await avisarTelefonos(db, "u1", ["t1"], async () => new Response(FCM_UNREGISTERED, { status: 404 }));
  assert.deepEqual(envios, ["fallo"]);
});

const MENSAJE = { table: "messages", record: { id: "m1", chat_id: "c1", autor_id: "comprador", texto: "hola" } };

/** La funcion que se sube, con sus archivos dentro. */
const empaquetada: Promise<string> = esbuild.build({
  entryPoints: [fileURLToPath(new URL("../supabase/functions/send-push/index.ts", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", write: false,
}).then(({ outputFiles: [{ text }] }: { outputFiles: { text: string }[] }) => text);

/** Lo que contesta un servicio la primera vez, la segunda...; null es que no contesta. */
type Contesta = (vez: number) => Response | null;

/** Un mensaje nuevo de "comprador" para "vendedor", o lo que mande el disparador, por la funcion entera. */
async function mensajeNuevo(
  telefonos: Resp,
  fcm: (token: string, vez: number) => Response | null,
  evento: object = MENSAJE,
  quiere: Quiere = () => true,
  tablas: Parameters<typeof dbFalsa>[0] = {},
  google: Contesta = () => Response.json({ access_token: "a" }),
) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const entorno: Record<string, string> = {
    SB_SECRET_KEY: "secreto",
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: "p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }),
  };
  const db = dbFalsa({
    chats: { data: { comprador_id: "comprador", vendedor_id: "vendedor" } },
    notifications: { count: 0 },
    "chats:comprador": { data: [] },
    "chats:vendedor": { data: [{ no_leidos_vendedor: 3 }] },
    dispositivos_push: (filtros) => filtros.includes("borrar") ? { data: [{ token: "x" }] } : telefonos,
    ...tablas,
  });
  db.quiere = quiere;
  const avisos: Record<string, any> = {};
  /** Cada peticion que sale, en orden: "google" o el telefono, y lo que se le mando. */
  const pedidas: { a: string; mensaje?: unknown }[] = [];
  // El reloj solo avanza con las esperas y con quien no contesta, que se corta al cumplirse su plazo.
  let ahora = 0;
  const reloj = {
    performance: { now: () => ahora },
    AbortSignal: { timeout: (plazo: number) => ({ plazo }) },
    setTimeout: (listo: () => void, ms: number) => { ahora += ms; queueMicrotask(listo); },
  };
  const fetch = async (url: string, { body, signal }: { body: string; signal?: { plazo: number } }) => {
    const mensaje = url.startsWith("https://oauth2.googleapis.com/") ? undefined : JSON.parse(body).message;
    const a = mensaje?.token ?? "google";
    pedidas.push({ a, mensaje });
    const vez = pedidas.filter((p) => p.a === a).length;
    if (mensaje) avisos[a] = mensaje;
    const respuesta = mensaje ? fcm(a, vez) : google(vez);
    if (respuesta) return respuesta;
    assert.ok(signal, "una peticion sin plazo se queda esperando para siempre");
    ahora += signal.plazo;
    throw new DOMException("no contesto", "TimeoutError");
  };
  let atender = async (_: Request): Promise<Response> => { throw new Error("la funcion no llamo a serve()"); };
  const remotos = { serve: (fn: typeof atender) => { atender = fn; }, createClient: () => db };
  new Function("require", "module", "Deno", "fetch", ...Object.keys(reloj), await empaquetada)(
    () => remotos, { exports: {} }, { env: { get: (nombre: string) => entorno[nombre] } }, fetch, ...Object.values(reloj));
  const respuesta = await atender(new Request("https://x.test", {
    method: "POST",
    headers: { authorization: "Bearer secreto" },
    body: JSON.stringify({ type: "INSERT", ...evento }),
  }));
  return {
    status: respuesta.status, cuerpo: await respuesta.json(), avisos, pedidas, tardo: ahora, llamadas: db.llamadas, preguntas: db.preguntas,
  };
}

test("la funcion avisa a todos los telefonos de quien recibe y quita el que ya no existe", async () => {
  const { status, cuerpo, avisos, llamadas } = await mensajeNuevo(
    { data: [{ token: "t1" }, { token: "t2" }, { token: "t3" }] },
    (token) => token === "t2" ? new Response(FCM_UNREGISTERED, { status: 404 }) : new Response("{}"),
  );
  assert.deepEqual([status, cuerpo], [200, { success: true, targetId: "m1" }]);
  assert.deepEqual(Object.keys(avisos), ["t1", "t2", "t3"]);
  for (const aviso of Object.values(avisos)) {
    assert.deepEqual(aviso.notification, { title: "Nuevo mensaje en Vicino", body: "hola" });
    assert.deepEqual(aviso.data, { url: "/chat/c1", recordId: "m1" });
    assert.equal(aviso.apns.payload.aps.badge, 3);
  }
  assert.deepEqual(llamadas.filter((l) => l.tabla === "dispositivos_push").map((l) => l.filtros), [
    ["user_id=vendedor", "registrado_en desc", "10 filas"],
    ["borrar", "user_id=vendedor", "token=t2"],
  ]);
});

test("la funcion: sin telefonos vivos se ignora; un fallo de FCM o de la base se ve como 500", async () => {
  const nadie = await mensajeNuevo({ data: [] }, () => new Response("{}"));
  assert.deepEqual([nadie.status, nadie.cuerpo.ignored, nadie.avisos], [200, true, {}]);
  const muertos = await mensajeNuevo({ data: [{ token: "t1" }] }, () => new Response(FCM_UNREGISTERED, { status: 404 }));
  assert.deepEqual([muertos.status, muertos.cuerpo.ignored], [200, true]);
  const conFallo = await mensajeNuevo({ data: [{ token: "t1" }, { token: "t2" }] }, (t) => new Response("{}", { status: t === "t1" ? 200 : 503 }));
  assert.equal(conFallo.status, 500);
  assert.equal((await mensajeNuevo({ error: { code: "42P01" } }, () => new Response("{}"))).status, 500);
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Una fila de la campana, como la manda el disparador de 20261222224103. */
const campana = (tipo: string, data: object | null) => ({
  table: "notifications",
  record: { id: "n1", user_id: "clara", tipo, titulo: "Titulo", mensaje: "Cuerpo", data, leida: false },
});
const unTelefono: Resp = { data: [{ token: "t1" }] };
const bien = () => new Response("{}");

/** Lo de la campana que suena: con que interruptor se calla y como acaba lo que abre. */
const SUENAN: Record<string, [interruptor: string, abre: string]> = {
  recordatorio_cita_1d: ["ventas", uuid(7)],
  recordatorio_cita_1h: ["ventas", uuid(7)],
  solicitud_oferta: ["ventas", uuid(8)],
  recordatorio_cliente: ["ventas", uuid(5)],
  comunidad_evento_recordatorio: ["comunidades", `${uuid(10)}/eventos/${uuid(11)}`],
};

test("la campana suena en el telefono con su texto y abre lo mismo que al tocarla", async () => {
  const datos = { chat_id: uuid(5), appointment_id: uuid(7), request_id: uuid(8), seller_id: uuid(9), community_id: uuid(10), event_id: uuid(11) };
  assert.deepEqual([...AVISOS_DE_LA_CAMPANA.keys()].sort(), Object.keys(SUENAN).sort());
  for (const [tipo, [interruptor, abre]] of Object.entries(SUENAN)) {
    const { status, avisos, llamadas, preguntas } = await mensajeNuevo(unTelefono, bien, campana(tipo, datos));
    assert.equal(status, 200, tipo);
    assert.deepEqual(avisos.t1.notification, { title: "Titulo", body: "Cuerpo" }, tipo);
    assert.deepEqual(avisos.t1.data, { url: getNotificationHref(tipo, datos), recordId: "n1" }, tipo);
    assert.ok(avisos.t1.data.url.endsWith(`/${abre}`), tipo);
    assert.deepEqual(preguntas, [{ p_user_id: "clara", p_tipo: interruptor }], tipo);
    assert.deepEqual(llamadas.find((l) => l.tabla === "dispositivos_push")?.filtros[0], "user_id=clara", tipo);
  }
});

test("a la campana le falta un id o no es un id: abre lo mismo que al tocarla", async () => {
  const suelto = "no-es-un-id";
  for (const datos of [null, { community_id: uuid(10) }, { community_id: uuid(10), event_id: suelto }, { community_id: suelto, event_id: uuid(11) }]) {
    for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
      const { avisos } = await mensajeNuevo(unTelefono, bien, campana(tipo, datos));
      assert.equal(avisos.t1.data.url, getNotificationHref(tipo, datos ?? {}), tipo);
      // La app solo abre lo que pasa esta guarda (hooks/usePushNotifications.ts).
      assert.equal(destinoSeguro(avisos.t1.data.url), avisos.t1.data.url, tipo);
    }
  }
});

test("quien apago el interruptor de un aviso de la campana no lo recibe en el telefono", async () => {
  for (const [tipo, [apagado]] of Object.entries(SUENAN)) {
    const { status, cuerpo, avisos } = await mensajeNuevo(unTelefono, bien, campana(tipo, {}), (interruptor) => interruptor !== apagado);
    assert.deepEqual([status, cuerpo.ignored, avisos], [200, true, {}], tipo);
  }
});

test("un tipo que solo va en la campana, o que ya suena por otro lado, no se manda aqui", async () => {
  for (const tipo of ["cita_agendada", "cita_cancelada", "message", "comunidad_evento", "constructor"]) {
    const { status, avisos } = await mensajeNuevo(unTelefono, bien, campana(tipo, {}));
    assert.deepEqual([status, avisos], [400, {}], tipo);
  }
});

/** Lo que pide la base por un aviso de pagos (pagos_avisar_a, 20261231000300): suena como una oferta y lo que abre va en el id. */
const dePagos = (id: string) => ({
  table: "notifications",
  record: { id, user_id: "clara", tipo: "solicitud_oferta", titulo: "Pago al recibir de $1,250.00", mensaje: "Cuerpo", data: {} },
});

test("un aviso de pagos suena con el interruptor de ventas y le llega al telefono lo que abre", async () => {
  for (const [id, abre] of [[`pago-chat:${uuid(5)}:0a1b2c3d4e5f`, `/chat/${uuid(5)}`], ["pago-alerta:0a1b2c3d4e5f", "/admin/pagos"]] as const) {
    const { status, avisos: { t1 }, preguntas } = await mensajeNuevo(unTelefono, bien, dePagos(id));
    assert.deepEqual([status, preguntas], [200, [{ p_user_id: "clara", p_tipo: "ventas" }]]);
    assert.deepEqual(t1.notification, { title: "Pago al recibir de $1,250.00", body: "Cuerpo" });
    assert.equal(rutaDeAvisoDePago(t1.data.recordId), abre);
    // Dos avisos de la misma venta no se tapan, y un iPhone no acepta un id de mas de 64 bytes.
    assert.deepEqual([t1.android.notification.tag, t1.apns.headers["apns-collapse-id"]], [id, id]);
    assert.ok(Buffer.byteLength(id) <= 64);

    const { cuerpo, avisos } = await mensajeNuevo(unTelefono, bien, dePagos(id), (interruptor) => interruptor !== "ventas");
    assert.deepEqual([cuerpo.ignored, avisos], [true, {}]);
  }
});

/** Ana compra y Zafiro, la tienda de Marta, vende. */
const PERFILES: Record<string, object> = {
  comprador: { nombre: "Ana Pérez", es_vendedor: false, seller_type: "casual", nombre_negocio: null },
  vendedor: { nombre: "Marta Prueba", es_vendedor: true, seller_type: "business", nombre_negocio: "Zafiro" },
};
const conNombres: Parameters<typeof dbFalsa>[0] = {
  profiles: ([id]) => ({ data: PERFILES[id!.slice(3)] }),
  products_services: ([id]) => ({ data: { titulo: id === "id=corte" ? "Corte de cabello" : "Mesa de madera" } }),
};
const CITA = {
  table: "appointments",
  record: { id: "a1", buyer_id: "comprador", seller_id: "vendedor", product_id: "corte", appointment_date: "2026-12-26", appointment_start: "16:00:00" },
};
const VENTA = {
  table: "sale_confirmations",
  record: { id: "s1", chat_id: "c1", buyer_id: "comprador", seller_id: "vendedor", initiated_by: "comprador", product_id: "mesa", terms_snapshot: { title: "Mesa de madera" } },
};
/** Lo que ensena el telefono, igual en Android y en iPhone, y lo que abre. */
function pantalla(aviso: any) {
  assert.deepEqual(aviso.apns.payload.aps.alert, aviso.notification);
  return [aviso.notification.title, aviso.notification.body, aviso.data.url];
}

test("el aviso dice quien y que, le llega a quien toca y abre lo mismo", async () => {
  const casos: Array<[string, object, string, string[]]> = [
    ["mensaje", MENSAJE, "vendedor", ["Ana Pérez", "hola", "/chat/c1"]],
    ["mensaje de la tienda", { ...MENSAJE, record: { ...MENSAJE.record, autor_id: "vendedor" } }, "comprador", ["Zafiro", "hola", "/chat/c1"]],
    ["solicitud de compra", mensajeDe("comprador", { message_type: "purchase_intent", texto: "🛒 Ana Pérez quiere comprar: Mesa de madera por $1,500 MXN" }), "vendedor", ["Ana Pérez", "🛒 Quiere comprar: Mesa de madera por $1,500 MXN", "/chat/c1"]],
    ["cita", CITA, "vendedor", ["Nueva cita: Corte de cabello", "Ana Pérez · sáb 26 dic, 4:00 p. m.", "/citas"]],
    ["venta que pide quien compra", VENTA, "vendedor", ["Confirma una venta", "Ana Pérez · Mesa de madera", "/chat/c1"]],
    ["venta que pide la tienda", { ...VENTA, record: { ...VENTA.record, initiated_by: "vendedor" } }, "comprador", ["Confirma una venta", "Zafiro · Mesa de madera", "/chat/c1"]],
    ["venta sin chat", { ...VENTA, record: { ...VENTA.record, chat_id: null, terms_snapshot: null } }, "vendedor", ["Confirma una venta", "Ana Pérez · Mesa de madera", "/historial"]],
  ];
  for (const [caso, evento, quien, esperado] of casos) {
    const { status, avisos, preguntas } = await mensajeNuevo(unTelefono, bien, evento, undefined, conNombres);
    assert.equal(status, 200, caso);
    assert.deepEqual(pantalla(avisos.t1), esperado, caso);
    assert.deepEqual(preguntas.map((p) => p.p_user_id), [quien], caso);
  }
});

test("una venta que no guardó su chat abre el de esas dos personas; si no hay o no se puede saber, el historial", async (t) => {
  t.mock.method(console, "warn", () => {});
  const sinChat = { ...VENTA, record: { ...VENTA.record, chat_id: null } };
  const casos: Array<[string, Resp | (() => Resp), string]> = [
    ["hay chat", { data: [{ id: "c9" }] }, "/chat/c9"],
    ["no hay", { data: [] }, "/historial"],
    ["no se pudo leer", { error: { code: "57014" } }, "/historial"],
    ["se cortó", () => { throw new TypeError("sin red"); }, "/historial"],
  ];
  for (const [caso, pareja, abre] of casos) {
    const { status, avisos, llamadas } = await mensajeNuevo(unTelefono, bien, sinChat, undefined, { ...conNombres, "chats:pareja": pareja });
    assert.equal(status, 200, caso);
    assert.equal(avisos.t1.data.url, abre, caso);
    // Pudo abrirlo cualquiera de las dos.
    assert.deepEqual(llamadas.find((l) => l.filtros.some((f) => f.startsWith("o:")))?.filtros, [
      "o:and(comprador_id.eq.comprador,vendedor_id.eq.vendedor),and(comprador_id.eq.vendedor,vendedor_id.eq.comprador)",
    ], caso);
  }
});

test("proponer y cancelar la misma venta suena dos veces: la primera y la que sigue a la cancelación; las demás del rato, no", async (t) => {
  t.mock.method(console, "warn", () => {});
  const creada = "2026-12-28T18:00:00.000Z";
  const evento = { ...VENTA, record: { ...VENTA.record, created_at: creada } };
  const repetida = await mensajeNuevo(unTelefono, bien, evento, undefined, { ...conNombres, sale_confirmations: { data: [{ id: "s0" }, { id: "s00" }] } });
  assert.deepEqual([repetida.status, repetida.cuerpo.ignored, repetida.avisos], [200, true, {}]);
  // La misma persona, a la misma, de la misma publicación, cancelada por quien la propuso y hace diez minutos o menos.
  assert.deepEqual(repetida.llamadas.find((l) => l.tabla === "sale_confirmations")?.filtros, [
    "buyer_id=comprador", "seller_id=vendedor", "product_id=mesa", "initiated_by=comprador", "cancelled_by=comprador",
    "id!=s1", "created_at>2026-12-28T17:50:00.000Z", "2 filas",
  ]);
  for (const [caso, venta, anterior] of [
    ["la primera", evento, { data: [] }],
    // La cancelación ya sonó: si esta se callara, lo último que se oye es que ya no hay venta, y hay una por confirmar.
    ["la que sigue a la primera cancelación", evento, { data: [{ id: "s0" }] }],
    ["no se pudo saber", evento, { error: { code: "57014" } }],
    ["se cortó", evento, () => { throw new TypeError("sin red"); }],
    ["llegó sin su fecha", VENTA, { data: [{ id: "s0" }, { id: "s00" }] }],
  ] as Array<[string, object, Resp | (() => Resp)]>) {
    const { cuerpo, avisos } = await mensajeNuevo(unTelefono, bien, venta, undefined, { ...conNombres, sale_confirmations: anterior });
    assert.deepEqual([cuerpo.success, avisos.t1?.data.url], [true, "/chat/c1"], caso);
  }
});

test("un correo se reconoce en el nombre igual que en los formularios de la app", () => {
  for (const nombre of [
    "ana@correo.mx", "Ana (ana.perez@correo.com.mx)", "a@b.co", "ana@correo.", "ana@correo.m", "ana@correo.m1", "ana@ correo.mx",
    "@anaperez", "Tacos @ Centro", "Ana @correo.mx", "ñandú@peñón.méxico", "Café 3.5", "Ana Pérez",
  ]) {
    assert.equal(nombrePublico({ nombre }), nombreSinCorreo(nombre) ? nombre : "", nombre);
  }
});

test("un aviso no se pierde por no saber un nombre: sale con el texto general", async (t) => {
  t.mock.method(console, "warn", () => {});
  const casos: Array<[object, string[]]> = [
    [MENSAJE, ["Nuevo mensaje en Vicino", "hola", "/chat/c1"]],
    [CITA, ["¡Nueva solicitud de cita!", "Alguien ha solicitado reservar un servicio contigo.", "/citas"]],
    [VENTA, ["Confirma una venta", "Un usuario quiere confirmar la venta de un producto.", "/chat/c1"]],
  ];
  const rotas: Array<Resp | (() => Resp)> = [{ data: null }, { error: { code: "57014" } }, () => { throw new TypeError("sin red"); }];
  for (const rota of rotas) {
    for (const [evento, esperado] of casos) {
      const { status, cuerpo, avisos } = await mensajeNuevo(unTelefono, bien, evento, undefined, { profiles: rota, products_services: rota });
      assert.deepEqual([status, cuerpo.success], [200, true]);
      assert.deepEqual(pantalla(avisos.t1), esperado);
    }
  }
});

test("titulo y cuerpo van recortados, y el nombre solo se lee si el aviso va a salir", async () => {
  const largo = { ...MENSAJE, record: { ...MENSAJE.record, texto: "¿Sigue disponible? ".repeat(200) } };
  const { avisos } = await mensajeNuevo(unTelefono, bien, largo, undefined, { profiles: { data: { ...PERFILES.comprador, nombre: "Ana ".repeat(25) } } });
  const [titulo, cuerpo] = pantalla(avisos.t1);
  assert.ok(titulo.length <= 50 && titulo.endsWith("…"), titulo);
  assert.ok(cuerpo.length <= 178 && cuerpo.startsWith("¿Sigue disponible?") && cuerpo.endsWith("…"), cuerpo);

  for (const [telefonos, quiere] of [[unTelefono, () => false], [{ data: [] }, () => true]] as const) {
    const { llamadas } = await mensajeNuevo(telefonos, bien, CITA, quiere, conNombres);
    assert.deepEqual(llamadas.filter((l) => ["profiles", "products_services"].includes(l.tabla)), []);
  }
});

const mensajeDe = (autor_id: string, campos: object = {}) =>
  ({ table: "messages", record: { ...MENSAJE.record, autor_id, message_type: "user_text", es_aviso_automatico: false, ...campos } });
/** Lo que una cita o una venta dejan escrito en el chat con las palabras de quien la agenda o la cierra. */
const constancia = (autor_id: string, texto: string) => mensajeDe(autor_id, { texto, es_aviso_automatico: true });
const deLaBase = (autor_id: string, message_type: string) => mensajeDe(autor_id, { message_type });
const ventaDe = (initiated_by: string) => ({ ...VENTA, record: { ...VENTA.record, initiated_by } });
/** Una conversacion de otra red que pasa a tener algo sin leer, como la manda el disparador de 20261228000800. */
const deOtraRed = (table: string, plataforma: string | null = null) =>
  ({ type: "UPDATE", table, record: { id: uuid(5), negocio_id: "vendedor", plataforma } });

/** Las filas que inserta cada hecho y su unico aviso: a quien, con que interruptor y que abre. */
const HECHOS: Array<[hecho: string, filas: object[], aviso: [quien: string, interruptor: string, abre: string]]> = [
  ["alguien escribe", [mensajeDe("comprador")], ["vendedor", "chat", "/chat/c1"]],
  ["alguien manda una foto", [mensajeDe("vendedor", { texto: "" })], ["comprador", "chat", "/chat/c1"]],
  ["le escriben por WhatsApp", [deOtraRed("conversaciones_whatsapp")], ["vendedor", "chat", `/chat/whatsapp/${uuid(5)}`]],
  ["le escriben por Instagram", [deOtraRed("conversaciones_meta", "instagram")], ["vendedor", "chat", `/chat/redes/${uuid(5)}`]],
  ["le escriben por Messenger", [deOtraRed("conversaciones_meta", "messenger")], ["vendedor", "chat", `/chat/redes/${uuid(5)}`]],
  ["solicitud de compra", [deLaBase("comprador", "purchase_intent")], ["vendedor", "ventas", "/chat/c1"]],
  ["quien vende acepta la solicitud", [ventaDe("vendedor")], ["comprador", "ventas", "/chat/c1"]],
  ["quien vende rechaza la solicitud", [constancia("vendedor", 'Rechacé tu solicitud de compra de "Mesa de madera".')], ["comprador", "ventas", "/chat/c1"]],
  ["quien compra pide confirmar la venta", [ventaDe("comprador"), deLaBase("comprador", "sale_proposed")], ["vendedor", "ventas", "/chat/c1"]],
  ["quien vende pide confirmar la venta", [ventaDe("vendedor"), deLaBase("vendedor", "sale_proposed")], ["comprador", "ventas", "/chat/c1"]],
  ["venta confirmada", [deLaBase("vendedor", "sale_confirmed")], ["comprador", "ventas", "/chat/c1"]],
  ["venta cancelada", [constancia("comprador", 'Cancelé la venta de "Mesa de madera".')], ["vendedor", "ventas", "/chat/c1"]],
  ["venta por vencer", [mensajeDe("comprador", { message_type: "venta_por_vencer", es_aviso_automatico: true })], ["vendedor", "ventas", "/chat/c1"]],
  ["venta vencida", [mensajeDe("vendedor", { message_type: "venta_vencida", es_aviso_automatico: true })], ["comprador", "ventas", "/chat/c1"]],
  ["pago apartado", [deLaBase("comprador", "pago_apartado")], ["vendedor", "ventas", "/chat/c1"]],
  ["pago cobrado", [deLaBase("vendedor", "pago_cobrado")], ["comprador", "ventas", "/chat/c1"]],
  ["cita nueva", [CITA, constancia("comprador", 'Agendé una cita para "Corte de cabello" el 26/12 a las 4:00 PM.')], ["vendedor", "ventas", "/citas"]],
  ["cita nueva, con la app de antes", [CITA, constancia("comprador", 'Agende una cita para "Corte de cabello" el 26/12 a las 16:00.')], ["vendedor", "ventas", "/citas"]],
  ["cita cancelada", [constancia("vendedor", 'Cancelé la cita para "Corte de cabello" del sáb 26 dic a las 4:00 p. m..')], ["comprador", "ventas", "/chat/c1"]],
  ["recordatorio de una cita", [campana("recordatorio_cita_1h", {})], ["clara", "ventas", "/citas"]],
  ["recordatorio de un cliente", [campana("recordatorio_cliente", { chat_id: uuid(5) })], ["clara", "ventas", `/chat/${uuid(5)}`]],
  ["oferta a una solicitud", [campana("solicitud_oferta", {})], ["clara", "ventas", "/?feed=solicitudes"]],
  ["recordatorio de un evento", [campana("comunidad_evento_recordatorio", { community_id: uuid(10), event_id: uuid(11) })], ["clara", "comunidades", `/comunidades/${uuid(10)}/eventos/${uuid(11)}`]],
];

/** Los avisos que suenan con esas filas, una por una como las manda la base. */
async function loQueSuena(filas: object[], quiere?: Quiere) {
  const suenan: string[][] = [];
  for (const fila of filas) {
    const { status, cuerpo, avisos, preguntas } = await mensajeNuevo(unTelefono, bien, fila, quiere, conNombres);
    assert.equal(status, 200);
    if (avisos.t1) suenan.push([preguntas[0].p_user_id, preguntas[0].p_tipo, avisos.t1.data.url]);
    else assert.equal(cuerpo.ignored, true);
  }
  return suenan;
}

test("cada hecho suena una sola vez, a quien toca y con su interruptor", async () => {
  for (const [hecho, filas, aviso] of HECHOS) assert.deepEqual(await loQueSuena(filas), [aviso], hecho);
});

test("apagar un interruptor calla lo suyo y nada mas", async () => {
  assert.deepEqual(HECHOS.filter(([, , [, interruptor]]) => !esClaveNotificacion(interruptor)), [], "su interruptor no esta en la app");
  for (const apagado of CLAVES_NOTIFICACION) {
    for (const [hecho, filas, aviso] of HECHOS) {
      const esperado = aviso[1] === apagado ? [] : [aviso];
      assert.deepEqual(await loQueSuena(filas, (interruptor) => interruptor !== apagado), esperado, `${hecho}, sin «${apagado}»`);
    }
  }
});

test("lo de otra red dice por donde le escribieron, abre esa conversacion y no se amontona", async () => {
  for (const [table, plataforma, titulo, pagina] of [
    ["conversaciones_whatsapp", null, "Te escribieron por WhatsApp", "whatsapp"],
    ["conversaciones_meta", "instagram", "Te escribieron por Instagram", "redes"],
    ["conversaciones_meta", "messenger", "Te escribieron por Messenger", "redes"],
  ] as const) {
    const { avisos: { t1 }, llamadas } = await mensajeNuevo(unTelefono, bien, deOtraRed(table, plataforma), undefined, conNombres);
    assert.deepEqual(pantalla(t1), [titulo, "Toca para leer y contestar.", `/chat/${pagina}/${uuid(5)}`]);
    // La app solo abre lo que pasa esta guarda (hooks/usePushNotifications.ts), y la pantalla existe.
    assert.equal(destinoSeguro(t1.data.url), t1.data.url);
    assert.ok(existsSync(new URL(`../apps/web/app/(marketplace)/chat/${pagina}/[id]/page.tsx`, import.meta.url)), pagina);
    // El siguiente aviso de esa conversacion ocupa el lugar de este.
    assert.deepEqual([t1.android.notification.tag, t1.apns.headers["apns-collapse-id"]], [uuid(5), uuid(5)]);
    assert.deepEqual(llamadas.filter((l) => l.tabla === "profiles"), [], "quien escribio no se busca");
  }
});

test("solo se atiende lo que mandan los disparadores: cada tabla con su evento", async () => {
  for (const evento of [
    { ...deOtraRed("conversaciones_whatsapp"), type: "INSERT" },
    { ...MENSAJE, type: "UPDATE" },
    { ...CITA, type: "DELETE" },
    deOtraRed("mensajes_whatsapp"),
    deOtraRed("constructor"),
    { type: undefined },
  ]) {
    const { status, avisos } = await mensajeNuevo(unTelefono, bien, evento);
    assert.deepEqual([status, avisos], [400, {}], JSON.stringify(evento));
  }
});

test("solo lo que escribe una persona es «Mensajes de chat»", () => {
  for (const suyo of [{}, { message_type: null }, { message_type: "user_text" }, { message_type: "user_text", es_aviso_automatico: null }]) {
    assert.equal(interruptorDelMensaje(suyo), "chat", JSON.stringify(suyo));
  }
  for (const solo of [{ message_type: "user_text", es_aviso_automatico: true }, { message_type: "pago_vencido" }, { message_type: "un_tipo_que_aun_no_existe" }]) {
    assert.equal(interruptorDelMensaje(solo), "ventas", JSON.stringify(solo));
  }
});

test("en el chat solo se calla lo que ya suena con su propia fila", () => {
  const texto = `${CITA_EN_EL_CHAT}Corte" el 26/12 a las 4:00 PM.`;
  assert.equal(yaSuenaPorOtroLado({ message_type: "sale_proposed" }), true);
  assert.equal(yaSuenaPorOtroLado({ message_type: "user_text", es_aviso_automatico: true, texto }), true);
  // send-push se publica antes que la app: una pestaña abierta sigue mandando el de antes.
  assert.equal(yaSuenaPorOtroLado({ message_type: "user_text", es_aviso_automatico: true, texto: `${CITA_EN_EL_CHAT_ANTES}Corte" el 26/12 a las 16:00.` }), true);
  for (const suena of [
    { message_type: "user_text", es_aviso_automatico: false, texto }, // lo tecleo alguien
    { message_type: "user_text", texto },
    { message_type: "user_text", es_aviso_automatico: true, texto: `Cancelé. ${texto}` },
    { message_type: "user_text", es_aviso_automatico: true, texto: null },
    { message_type: "sale_confirmed", es_aviso_automatico: true, texto },
    {},
  ]) assert.equal(yaSuenaPorOtroLado(suena), false, JSON.stringify(suena));
});

test("el mensaje de la cita nueva se reconoce por el texto que compone la app", () => {
  const acciones = readFileSync(new URL("../apps/web/app/(marketplace)/chat/actions.ts", import.meta.url), "utf8");
  const avisar = acciones.slice(acciones.indexOf("export async function avisarCitaEnChat("), acciones.indexOf("export async function markAsRead("));
  assert.ok(avisar.includes(`\`${CITA_EN_EL_CHAT}\${params.tituloProducto}"`), "cambio el texto de avisarCitaEnChat");
  assert.match(avisar, /guardarMensaje\(\{[^}]*\btexto, avisoAutomatico: true \}\)/);
});

test("la solicitud de compra se reconoce por el texto que compone la base", () => {
  const migraciones = new URL("../supabase/migrations/", import.meta.url);
  const ultima = readdirSync(migraciones).sort().map((archivo) => readFileSync(new URL(archivo, migraciones), "utf8"))
    .filter((sql) => /CREATE OR REPLACE FUNCTION public\.iniciar_conversacion\s*\(/i.test(sql)).at(-1);
  assert.match(ultima ?? "", /v_texto := chr\(128722\) \|\| ' ' \|\| [^;]*?\|\| ' quiere comprar: ' \|\| v_prod\.titulo/, "cambio el texto de iniciar_conversacion");
});

const caido = (status: number) => new Response("{}", { status });
/** Cuantas veces se le pidio a cada uno. */
const veces = (pedidas: { a: string }[]) => pedidas.reduce<Record<string, number>>((n, { a }) => ({ ...n, [a]: (n[a] ?? 0) + 1 }), {});

test("un fallo pasajero se reintenta, y solo en el telefono que fallo", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { status, cuerpo, pedidas } = await mensajeNuevo(
    { data: ["bien", "mudo", "saturado", "tropieza"].map((token) => ({ token })) },
    (token, vez) => {
      if (token === "mudo" && vez === 1) return null;
      if (token === "saturado" && vez === 1) return caido(429);
      if (token === "tropieza" && vez <= 2) return caido(vez === 1 ? 500 : 503);
      return bien();
    },
  );
  assert.deepEqual([status, cuerpo.success], [200, true]);
  assert.deepEqual(veces(pedidas), { google: 1, bien: 1, mudo: 2, saturado: 2, tropieza: 3 });
});

test("el reenvio es el mismo aviso: si el primero si entro, el telefono lo cambia por el segundo", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { pedidas } = await mensajeNuevo(unTelefono, (_, vez) => vez === 1 ? null : bien());
  const [primero, segundo] = pedidas.filter((p) => p.a === "t1").map((p) => p.mensaje as any);
  assert.deepEqual(segundo, primero);
  assert.equal(primero.android.notification.tag, "m1");
  assert.equal(primero.apns.headers["apns-collapse-id"], "m1");
  // Dos avisos distintos no se tapan.
  const otro = await mensajeNuevo(unTelefono, bien, { ...MENSAJE, record: { ...MENSAJE.record, id: "m2" } });
  assert.deepEqual([otro.avisos.t1.android.notification.tag, otro.avisos.t1.apns.headers["apns-collapse-id"]], ["m2", "m2"]);
});

test("tras dos reintentos el fallo se ve; lo que no es pasajero no se repite", async (t) => {
  for (const metodo of ["warn", "error"] as const) t.mock.method(console, metodo, () => {});
  for (const [fcm, status, cuantas] of [
    [() => caido(503), 500, 3],
    [() => null, 500, 3],
    [() => caido(400), 500, 1],
    [() => new Response(FCM_UNREGISTERED, { status: 404 }), 200, 1],
    [(_: string, vez: number) => vez === 1 ? caido(503) : new Response(FCM_UNREGISTERED, { status: 404 }), 200, 2],
  ] as const) {
    const { pedidas, llamadas, ...respuesta } = await mensajeNuevo(unTelefono, fcm);
    assert.deepEqual([respuesta.status, veces(pedidas).t1], [status, cuantas]);
    const quitados = llamadas.filter((l) => l.filtros[0] === "borrar");
    assert.equal(quitados.length, status === 200 ? 1 : 0, "solo se quita el telefono que ya no existe");
  }
});

test("el permiso de Google tambien se reintenta, y sin el no se manda nada", async (t) => {
  for (const metodo of ["warn", "error"] as const) t.mock.method(console, metodo, () => {});
  const permiso = () => Response.json({ access_token: "a" });
  const casos: Array<[Contesta, number, Record<string, number>]> = [
    [(vez) => vez === 1 ? caido(503) : permiso(), 200, { google: 2, t1: 1 }],
    [(vez) => vez <= 2 ? null : permiso(), 500, { google: 2 }], // el tercero ya no cabe
    [() => caido(500), 500, { google: 3 }],
    [() => Response.json({ error: "invalid_grant" }, { status: 400 }), 500, { google: 1 }],
  ];
  for (const [google, status, cuantas] of casos) {
    const respuesta = await mensajeNuevo(unTelefono, bien, MENSAJE, undefined, {}, google);
    assert.deepEqual([respuesta.status, veces(respuesta.pedidas)], [status, cuantas]);
  }
});

test("con los servicios colgados todo termina antes de 10 segundos", async (t) => {
  for (const metodo of ["warn", "error"] as const) t.mock.method(console, metodo, () => {});
  const permiso = () => Response.json({ access_token: "a" });
  for (const google of [() => null, (vez: number) => vez === 1 ? null : permiso(), (vez: number) => vez === 1 ? caido(503) : permiso(), permiso] as Contesta[]) {
    const { status, tardo } = await mensajeNuevo(unTelefono, () => null, MENSAJE, undefined, {}, google);
    assert.equal(status, 500);
    assert.ok(tardo > 0 && tardo <= 10_000, `${tardo} ms`);
  }
});

test("ningun token llega a los registros", async (t) => {
  const escrito: unknown[] = [];
  for (const nivel of ["log", "info", "warn", "error"] as const) t.mock.method(console, nivel, (...args: unknown[]) => { escrito.push(...args); });
  await mensajeNuevo({ data: [{ token: "tok-muerto" }, { token: "tok-500" }, { token: "tok-roto" }] }, (token) => {
    if (token === "tok-roto") throw new TypeError("sin red");
    return token === "tok-muerto" ? new Response(FCM_UNREGISTERED, { status: 404 }) : new Response("boom", { status: 500 });
  });
  assert.ok(escrito.length >= 3);
  assert.doesNotMatch(escrito.map(String).join("\n"), /tok-/);
});
