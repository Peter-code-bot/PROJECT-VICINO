/**
 * send-push: globo real, a que telefonos se avisa y que pasa con los tokens que
 * FCM ya no conoce. Sin red: FCM, Google y la base son falsos.
 *
 *   pnpm exec tsx --test scripts/test-send-push-avisos.ts
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { destinoSeguro } from "../apps/web/lib/auth/destino-seguro.ts";
import { getNotificationHref } from "../apps/web/lib/notificaciones/destino.ts";
import {
  AVISOS_DE_LA_CAMPANA,
  avisarTelefonos,
  construirAps,
  contarNoLeidos,
  esTokenMuerto,
  leerTelefonos,
  soltarTokenMuerto,
} from "../supabase/functions/send-push/avisos.ts";

const require = createRequire(import.meta.url);
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("tsx")] }));

// Base de datos falsa: registra lo que se le pide y devuelve lo que diga cada tabla.
type Resp = { data?: unknown; error?: unknown; count?: number | null };
function dbFalsa(respuestas: Record<string, Resp | ((filtros: string[]) => Resp)>) {
  const llamadas: { tabla: string; filtros: string[] }[] = [];
  return {
    llamadas,
    preguntas: [] as { p_user_id: string; p_tipo: string }[],
    quiere: true,
    async rpc(this: { preguntas: unknown[]; quiere: boolean }, nombre: string, args: unknown) {
      assert.equal(nombre, "acepta_notificacion");
      this.preguntas.push(args);
      return { data: this.quiere, error: null };
    },
    from(tabla: string) {
      const filtros: string[] = [];
      llamadas.push({ tabla, filtros });
      const clave = () => {
        if (tabla !== "chats" || filtros.some((f) => f.startsWith("id="))) return tabla;
        return filtros.some((f) => f.startsWith("comprador_id")) ? "chats:comprador" : "chats:vendedor";
      };
      const b: Record<string, unknown> = {};
      for (const m of ["select", "neq", "single"]) b[m] = (..._: unknown[]) => b;
      b.delete = () => { filtros.push("borrar"); return b; };
      b.order = (col: string, { ascending }: { ascending: boolean }) => { filtros.push(`${col} ${ascending ? "asc" : "desc"}`); return b; };
      b.not = (col: string, op: string, val: unknown) => { filtros.push(`${col} not ${op} ${String(val)}`); return b; };
      b.limit = (filas: number) => { filtros.push(`${filas} filas`); return b; };
      b.eq = (col: string, val: unknown) => { filtros.push(`${col}=${String(val)}`); return b; };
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

test("contarNoLeidos: notificaciones + comprador + vendedor", async () => {
  const db = dbFalsa({
    notifications: { count: 2 },
    "chats:comprador": { data: [{ no_leidos_comprador: 1 }] },
    "chats:vendedor": { data: [{ no_leidos_vendedor: 3 }, { no_leidos_vendedor: 1 }] },
  });
  assert.equal(await contarNoLeidos(db, "u1"), 7);
  const n = db.llamadas.find((l) => l.tabla === "notifications")!;
  assert.deepEqual(n.filtros, ["user_id=u1", "leida=false"]);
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
  for (const rota of ["notifications", "chats:comprador", "chats:vendedor"]) {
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

/** Un mensaje nuevo de "comprador" para "vendedor", o lo que mande el disparador, por la funcion entera. */
async function mensajeNuevo(telefonos: Resp, fcm: (token: string) => Response, evento: object = MENSAJE, quiere = true) {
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
  });
  db.quiere = quiere;
  const avisos: Record<string, any> = {};
  const fetch = async (url: string, { body }: { body: string }) => {
    if (url.startsWith("https://oauth2.googleapis.com/")) return Response.json({ access_token: "a" });
    const { message } = JSON.parse(body);
    avisos[message.token] = message;
    return fcm(message.token);
  };
  const { outputFiles: [{ text }] } = await esbuild.build({
    entryPoints: [fileURLToPath(new URL("../supabase/functions/send-push/index.ts", import.meta.url))],
    bundle: true, platform: "node", format: "cjs", write: false,
  });
  let atender = async (_: Request): Promise<Response> => { throw new Error("la funcion no llamo a serve()"); };
  const remotos = { serve: (fn: typeof atender) => { atender = fn; }, createClient: () => db };
  new Function("require", "module", "Deno", "fetch", text)(
    () => remotos, { exports: {} }, { env: { get: (nombre: string) => entorno[nombre] } }, fetch);
  const respuesta = await atender(new Request("https://x.test", {
    method: "POST",
    headers: { authorization: "Bearer secreto" },
    body: JSON.stringify({ type: "INSERT", ...evento }),
  }));
  return { status: respuesta.status, cuerpo: await respuesta.json(), avisos, llamadas: db.llamadas, preguntas: db.preguntas };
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

test("la campana suena en el telefono con su texto y abre lo mismo que al tocarla", async () => {
  const datos = { appointment_id: uuid(7), request_id: uuid(8), seller_id: uuid(9) };
  assert.deepEqual([...AVISOS_DE_LA_CAMPANA.keys()].sort(), ["recordatorio_cita_1d", "recordatorio_cita_1h", "solicitud_oferta"]);
  for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
    const { status, avisos, llamadas, preguntas } = await mensajeNuevo(unTelefono, bien, campana(tipo, datos));
    assert.equal(status, 200, tipo);
    assert.deepEqual(avisos.t1.notification, { title: "Titulo", body: "Cuerpo" }, tipo);
    assert.deepEqual(avisos.t1.data, { url: getNotificationHref(tipo, datos), recordId: "n1" }, tipo);
    assert.match(avisos.t1.data.url, new RegExp(`/(${uuid(7)}|${uuid(8)})$`), tipo);
    assert.deepEqual(preguntas, [{ p_user_id: "clara", p_tipo: "ventas" }], tipo);
    assert.deepEqual(llamadas.find((l) => l.tabla === "dispositivos_push")?.filtros[0], "user_id=clara", tipo);
  }
});

test("la campana sin id en sus datos abre la misma lista que al tocarla", async () => {
  for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
    const { avisos } = await mensajeNuevo(unTelefono, bien, campana(tipo, null));
    assert.equal(avisos.t1.data.url, getNotificationHref(tipo, {}), tipo);
    // La app solo abre lo que pasa esta guarda (hooks/usePushNotifications.ts).
    assert.equal(destinoSeguro(avisos.t1.data.url), avisos.t1.data.url, tipo);
  }
});

test("quien apago «Ventas y citas» no recibe en el telefono ni el recordatorio ni la oferta", async () => {
  for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
    const { status, cuerpo, avisos } = await mensajeNuevo(unTelefono, bien, campana(tipo, {}), false);
    assert.deepEqual([status, cuerpo.ignored, avisos], [200, true, {}], tipo);
  }
});

test("un tipo de la campana que ya suena por otro lado no se manda aqui", async () => {
  for (const tipo of ["cita_agendada", "cita_cancelada", "message", "constructor"]) {
    const { status, avisos } = await mensajeNuevo(unTelefono, bien, campana(tipo, {}));
    assert.deepEqual([status, avisos], [400, {}], tipo);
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
