// Que cada funcion avise a Sentry cuando falla, una vez y sin datos de nadie, y que conteste lo mismo con Sentry o sin
// el. Se carga el index.ts real de las seis; sus imports de fuera se cambian por dobles y nada sale a la red. Solo Deno.
import assert from "node:assert/strict";

type Resultado = { data?: unknown; error?: unknown; count?: number | null };
/** Una respuesta fija, o la que toque cada vez. */
type Base = Record<string, Resultado | (() => Resultado)>;
type Atender = (peticion: Request) => Promise<Response>;
type Funcion =
  | "send-push" | "delete-account" | "send-appointment-reminders"
  | "recompute-rankings" | "purge-verification-documents" | "expire-confirmations";

const DSN = "https://abc123@sentry.test/42";
const LLAVE = "llave-de-prueba";
const USUARIO = "00000000-0000-4000-8000-000000000001";
const OTRO = "00000000-0000-4000-8000-000000000002";
/** Lo que no puede salir: va en el cuerpo, las cabeceras, las filas y el texto de cada error. */
const PRIVADO = ["Clara Prueba", "clara@example.invalid", "2220000000", "telefono-token", LLAVE, USUARIO, OTRO];
const TEXTO = PRIVADO.join(" ");
const fallo = (code: string) => ({ code, message: TEXTO, details: TEXTO, hint: TEXTO, name: TEXTO });

/** Lo que contesta la base de esta prueba: "tabla", "tabla:insert", "rpc:nombre", "list", "remove", "baja". */
let respuestas: Base = {};
let sinCliente = false;
const contestar = (clave: string, porOmision: Resultado = {}): Resultado => {
  const r = respuestas[clave] ?? porOmision;
  return { data: null, error: null, ...(typeof r === "function" ? r() : r) };
};

function consulta(tabla: string) {
  let clave = tabla;
  // deno-lint-ignore no-explicit-any
  const cadena: any = new Proxy({}, {
    get: (_, paso) => {
      if (paso === "then") {
        return Promise.prototype.then.bind(Promise.resolve(contestar(clave, { data: [] })));
      }
      return () => {
        if (["insert", "update", "delete"].includes(String(paso))) clave = `${tabla}:${String(paso)}`;
        return cadena;
      };
    },
  });
  return cadena;
}
const pedir = (clave: string) => Promise.resolve(contestar(clave));
function createClient() {
  if (sinCliente) throw new TypeError(TEXTO);
  return {
    from: consulta,
    rpc: (nombre: string) => pedir(`rpc:${nombre}`),
    storage: { from: () => ({ list: () => pedir("list"), remove: () => pedir("remove") }) },
    auth: {
      getUser: () => pedir("sesion"),
      admin: { deleteUser: () => pedir("baja"), signOut: () => pedir("salir") },
    },
  };
}

const cargadas = new Map<Funcion, Promise<Atender>>();
function cargar(funcion: Funcion): Promise<Atender> {
  const cargando = cargadas.get(funcion) ?? (async () => {
    const indice = new URL(`../${funcion}/index.ts`, import.meta.url);
    const codigo = (await Deno.readTextFile(indice))
      .replace(/import \{[^}]*\bcreateClient\b[^}]*\} from "https:[^"]+";/, "const { createClient } = globalThis.dobles;")
      .replace(/import \{ serve \} from "https:[^"]+";/, "const { serve } = globalThis.dobles;")
      .replace(/ from "(\.[^"]+)";/g, (_, ruta) => ` from "${new URL(ruta, indice)}";`);
    let atender: Atender | undefined;
    const serve = (recibida: Atender) => { atender = recibida; };
    Object.assign(globalThis, { dobles: { createClient, serve } });
    const deAntes = Deno.serve;
    Object.assign(Deno, { serve });
    try {
      await import(`data:application/typescript;charset=utf-8,${encodeURIComponent(codigo)}`);
    } finally {
      Object.assign(Deno, { serve: deAntes });
    }
    assert.ok(atender, `${funcion} no registro su manejador`);
    return atender;
  })();
  cargadas.set(funcion, cargando);
  return cargando;
}

interface Escena {
  base?: Base;
  cuerpo?: unknown;
  bearer?: string;
  /** Variables que faltan. */
  sin?: string[];
  dsn?: string;
  /** Lo que hace Sentry al recibir el aviso. */
  sentry?: (senal: AbortSignal) => Promise<Response>;
  /** El estado con que contesta FCM, o el error si no contesta. */
  fcm?: number | Error;
  /** Lo que dice FCM al rechazar. */
  fcmDice?: string;
  /** PAGOS_MODO, si el proyecto lo tiene. */
  modo?: string;
  google?: number;
  /** createClient truena. */
  sinCliente?: boolean;
}
interface Aviso { url: string; cabeceras: Headers; crudo: string; evento: Record<string, unknown> }

const base64url = (objeto: object) => btoa(JSON.stringify(objeto)).replace(/=+$/, "");
const sesion = (haceSegundos: number) =>
  `${base64url({ alg: "HS256" })}.${base64url({ sub: USUARIO, amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - haceSegundos }] })}.firma`;

const { privateKey } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"],
) as CryptoKeyPair;
const pem = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey))));

/** Llama a la funcion real y devuelve lo que contesto, lo que tardo y lo que le llego a Sentry. */
async function llamar(funcion: Funcion, escena: Escena = {}) {
  const atender = await cargar(funcion);
  const entorno: Record<string, string> = {
    SUPABASE_URL: "https://base.test", SB_SECRET_KEY: LLAVE, SB_PUBLISHABLE_KEY: "publicable", CRON_SECRET: LLAVE,
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: "p", client_email: PRIVADO[1], private_key: `-----BEGIN PRIVATE KEY-----${pem}-----END PRIVATE KEY-----` }),
    SENTRY_DSN: escena.dsn ?? DSN, PAGOS_MODO: escena.modo ?? "",
  };
  for (const [nombre, valor] of Object.entries(entorno)) Deno.env.set(nombre, valor);
  for (const nombre of ["PUSH_WEBHOOK_SECRET", ...(escena.sin ?? [])]) Deno.env.delete(nombre);
  respuestas = { sesion: { data: { user: { id: USUARIO, email: PRIVADO[1] } } }, ...escena.base };
  sinCliente = escena.sinCliente ?? false;

  const avisos: Aviso[] = [];
  const alFondo: Promise<unknown>[] = [];
  const deAntes = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  Object.assign(globalThis, {
    EdgeRuntime: { waitUntil: (p: Promise<unknown>) => { alFondo.push(p); } },
    // Las esperas de las funciones no se esperan aqui; el plazo de Sentry es un AbortSignal y si corre.
    setTimeout: (listo: () => void) => deAntes.setTimeout(listo, 0),
    fetch: (entrada: string, init: RequestInit) => {
      const url = String(entrada);
      if (url.includes("oauth2.googleapis.com")) {
        return Promise.resolve(Response.json(escena.google ? { error_description: TEXTO } : { access_token: "a" }, { status: escena.google ?? 200 }));
      }
      if (url.includes("fcm.googleapis.com")) {
        if (escena.fcm instanceof Error) return Promise.reject(escena.fcm);
        return Promise.resolve(new Response(escena.fcmDice ?? TEXTO, { status: escena.fcm ?? 200 }));
      }
      const crudo = String(init.body);
      avisos.push({ url, cabeceras: new Headers(init.headers), crudo, evento: JSON.parse(crudo.split("\n")[2]) });
      return escena.sentry?.(init.signal!) ?? Promise.resolve(new Response("{}"));
    },
  });
  const inicio = performance.now();
  try {
    const peticion = new Request(`https://funcion.test/?correo=${PRIVADO[1]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${escena.bearer ?? (funcion === "delete-account" ? sesion(60) : LLAVE)}`, "x-nombre": PRIVADO[1] },
      body: typeof escena.cuerpo === "string" ? escena.cuerpo : JSON.stringify(escena.cuerpo ?? {}),
    });
    const respuesta = await atender(peticion).then(
      async (r) => ({ status: r.status, cuerpo: await r.text(), cabeceras: [...r.headers] }),
      (error) => ({ trono: error }),
    );
    const tardo = performance.now() - inicio;
    // Lo del fondo puede dejar mas cosas en el fondo.
    for (let i = 0; i < alFondo.length; i++) await alFondo[i];
    return { respuesta, tardo, tardoElFondo: performance.now() - inicio, avisos };
  } finally {
    Object.assign(console, { error: deAntes.error, warn: deAntes.warn });
    Object.assign(globalThis, { fetch: deAntes.fetch, setTimeout: deAntes.setTimeout, EdgeRuntime: undefined });
  }
}

const mensaje = { type: "INSERT", table: "messages", record: { id: OTRO, chat_id: OTRO, autor_id: OTRO, texto: TEXTO } };
const push = (base: Base = {}, mas: Escena = {}): Escena => ({
  cuerpo: mensaje,
  base: {
    chats: { data: { comprador_id: OTRO, vendedor_id: USUARIO } },
    "rpc:acepta_notificacion": { data: true },
    dispositivos_push: { data: [{ token: "telefono-token" }, { token: "telefono-token-2" }] },
    ...base,
  },
  ...mas,
});
/** Una cita dentro de esos minutos, en hora de Puebla (UTC-6): a 60 le toca su aviso; a 30, el repaso. */
const citaEn = (minutos: number) => {
  const enPuebla = new Date(Date.now() - 6 * 3_600_000 + minutos * 60_000).toISOString();
  return {
    id: OTRO, buyer_id: USUARIO, seller_id: OTRO, products_services: { titulo: TEXTO },
    appointment_date: enPuebla.slice(0, 10), appointment_start: enPuebla.slice(11, 19),
  };
};
const cita = citaEn(60);
const verificacion = { id: OTRO, user_id: USUARIO, status: "approved", ine_front_url: TEXTO, ine_back_url: null, selfie_url: null };
const archivo = { data: [{ id: OTRO, name: "ine.jpg" }] };

/** Asi contesta FCM cuando el telefono ya no tiene la app. */
const DADO_DE_BAJA: Escena = { fcm: 404, fcmDice: JSON.stringify({ error: { details: [{ errorCode: "UNREGISTERED" }] } }) };

/** [que falla, funcion, escena, estado que contesta (null: truena), paso, codigo, cuantos] */
const FALLAS: [string, Funcion, Escena, number | null, string, string?, number?][] = [
  ["sin sus llaves", "send-push", push({}, { sin: ["SB_SECRET_KEY"] }), 500, "sin_configurar"],
  ["un cuerpo que no es JSON", "send-push", { cuerpo: TEXTO }, 500, "peticion", "SyntaxError"],
  ["no se lee el chat", "send-push", push({ chats: { error: fallo("57014") } }), 500, "chat", "57014"],
  ["no se leen los telefonos", "send-push", push({ dispositivos_push: { error: fallo("42P01") } }), 500, "telefonos", "42P01"],
  ["sin la cuenta de Firebase", "send-push", push({}, { sin: ["FIREBASE_SERVICE_ACCOUNT"] }), 500, "credencial"],
  ["Google no da el permiso", "send-push", push({}, { google: 400 }), 500, "google", "400"],
  ...[400, 401, 403, 404, 503].map((fcm): typeof FALLAS[number] =>
    [`FCM rechaza el aviso con ${fcm}`, "send-push", push({}, { fcm }), 500, "fcm", String(fcm), 2]),
  ["FCM no contesta", "send-push", push({}, { fcm: new DOMException(TEXTO, "TimeoutError") }), 500, "fcm", "TimeoutError", 2],
  ["no se quita un telefono dado de baja", "send-push", push({ "dispositivos_push:delete": { error: fallo("42501") } }, DADO_DE_BAJA), 500, "fcm", "42501", 2],
  ["no se lee la preferencia, y se envia igual", "send-push", push({ "rpc:acepta_notificacion": { error: fallo("42501") } }), 200, "preferencia", "42501"],
  ["dos fallas en la misma llamada", "send-push", push({ "rpc:acepta_notificacion": { error: fallo("42501") } }, { fcm: 400 }), 500, "fcm", "400", 2],

  ["no se borran los datos", "delete-account", { base: { "rpc:delete_user_data": { error: fallo("23503") } } }, 500, "borrar_datos", "23503"],
  ["Auth no da la baja", "delete-account", { base: { baja: { error: { status: 500, message: TEXTO } } } }, 500, "baja_de_auth", "500"],
  ["excepcion", "delete-account", { sinCliente: true }, 500, "inesperado", "TypeError"],
  ["quedan archivos sin borrar", "delete-account", { base: { "rpc:archivos_de_la_cuenta": { error: fallo("57014") } } }, 200, "archivos_pendientes", undefined, 1],
  ["ni se pudo anotar cuales", "delete-account", {
    base: { "rpc:archivos_de_la_cuenta": { error: fallo("57014") }, "storage_cleanup_pending:insert": { error: fallo("42501") } },
  }, 200, "archivos_sin_anotar", undefined, 1],

  ["el barrido de archivos se interrumpe", "delete-account", { base: { sale_confirmations: { data: [null] } } }, 200, "barrido", "TypeError"],
  ["se interrumpe y no se pudo anotar", "delete-account", {
    base: { sale_confirmations: { data: [null] }, "storage_cleanup_pending:insert": { error: fallo("42501") } },
  }, 200, "barrido_sin_anotar", "TypeError"],

  ["sin su secreto", "send-appointment-reminders", { sin: ["CRON_SECRET"] }, 500, "sin_configurar"],
  ["no se leen las citas", "send-appointment-reminders", { base: { appointments: { error: fallo("57014") } } }, 500, "leer_citas", "57014", 2],
  ["no se guarda el recordatorio", "send-appointment-reminders", {
    base: { appointments: { data: [cita] }, "notifications:insert": { error: fallo("23514") } },
  }, 500, "guardar_aviso", "23514", 1],
  ["no se marca la cita", "send-appointment-reminders", {
    base: { appointments: { data: [cita] }, "appointments:update": { error: fallo("42501") } },
  }, 500, "marcar_cita", "42501", 1],
  ["en el repaso no se ve si ya se aviso", "send-appointment-reminders", {
    base: { appointments: { data: [citaEn(30)] }, notifications: { error: fallo("57014") } },
  }, 500, "ver_avisos", "57014", 1],
  ["excepcion", "send-appointment-reminders", { sinCliente: true }, null, "inesperado", "TypeError"],

  ["sin su secreto", "recompute-rankings", { sin: ["CRON_SECRET"] }, 500, "sin_configurar"],
  ["falla la base", "recompute-rankings", { base: { "rpc:recompute_seller_rankings": { error: fallo("57014") } } }, 500, "recalcular", "57014"],
  ["excepcion", "recompute-rankings", { sinCliente: true }, null, "inesperado", "TypeError"],

  ["sin su secreto", "expire-confirmations", { sin: ["CRON_SECRET"] }, 500, "sin_configurar"],
  ["falla la base", "expire-confirmations", { base: { "rpc:expire_stale_confirmations": { error: fallo("PGRST202") } } }, 500, "vencer", "PGRST202"],
  ["excepcion", "expire-confirmations", { sinCliente: true }, null, "inesperado", "TypeError"],

  ["sin su secreto", "purge-verification-documents", { sin: ["CRON_SECRET"] }, 500, "sin_configurar"],
  ["no se leen las resueltas", "purge-verification-documents", { base: { seller_verification: { error: fallo("57014") } } }, 500, "resueltas", "57014"],
  ["no se lee el almacen", "purge-verification-documents", { base: { list: { error: { status: 503, message: TEXTO } } } }, 500, "sobrantes", "503"],
  ["no se quitan las ligas", "purge-verification-documents", {
    base: { seller_verification: { data: [verificacion] }, "seller_verification:update": { error: fallo("42501") } },
  }, 200, "quitar_ligas", "42501", 1],
  ["no se borran los documentos", "purge-verification-documents", {
    base: { seller_verification: { data: [verificacion] }, list: archivo, remove: { error: { message: TEXTO } } },
  }, 200, "borrar_documentos", undefined, 1],
  ["no se guarda la constancia", "purge-verification-documents", {
    base: { seller_verification: { data: [verificacion] }, list: archivo, "verification_document_purge_log:insert": { error: fallo("42501") } },
  }, 500, "constancia", "42501", 1],
  ["excepcion", "purge-verification-documents", { sinCliente: true }, null, "inesperado", "TypeError"],
];

for (const [que, funcion, escena, estado, paso, codigo, cuantos] of FALLAS) {
  Deno.test(`${funcion}: ${que}: un aviso, sin datos de nadie y con la misma respuesta`, async () => {
    const { respuesta, avisos } = await llamar(funcion, escena);
    assert.equal("status" in respuesta ? respuesta.status : null, estado);
    assert.equal(avisos.length, 1, "un aviso, ni mas ni menos");

    const [{ url, cabeceras, crudo, evento }] = avisos;
    assert.equal(url, "https://sentry.test/api/42/envelope/");
    assert.match(cabeceras.get("x-sentry-auth") ?? "", /^Sentry sentry_version=7, sentry_client=[\w./-]+, sentry_key=abc123$/);
    const { event_id, timestamp, ...resto } = evento;
    assert.match(String(event_id), /^[0-9a-f]{32}$/);
    assert.ok(Math.abs(Number(timestamp) - Date.now() / 1000) < 60);
    // Entero: un dato de mas tambien es una falla.
    assert.deepEqual(resto, {
      platform: "other",
      level: "error",
      environment: "production",
      message: `${funcion}: ${paso}`,
      fingerprint: [funcion, paso, codigo ?? ""],
      tags: { funcion, paso, estado: String(estado ?? 500), ...(codigo && { codigo }) },
      extra: cuantos === undefined ? {} : { cuantos },
    });
    for (const dato of PRIVADO) assert.ok(!crudo.includes(dato), `el aviso lleva ${dato}`);

    const sinSentry = await llamar(funcion, { ...escena, dsn: "" });
    assert.deepEqual(sinSentry.avisos, []);
    assert.deepEqual(sinHora(sinSentry.respuesta), sinHora(respuesta));
  });
}

/** Dos llamadas no contestan la misma hora. */
const sinHora = (respuesta: unknown) => JSON.stringify(respuesta).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "hora");

const CALLADAS: [string, Funcion, Escena, number][] = [
  ["sale bien", "send-push", push(), 200],
  ["quien llama no trae la llave", "send-push", push({}, { bearer: "otra" }), 401],
  ["una tabla que no suena", "send-push", { cuerpo: { type: "INSERT", table: "otra", record: {} } }, 400],
  // Lo que contesta .single() cuando no hay fila.
  ["el chat ya no existe", "send-push", push({ chats: { error: fallo("PGRST116") } }), 500],
  ["el telefono esta dado de baja", "send-push", push({}, DADO_DE_BAJA), 200],
  ["quien recibe lo tiene apagado", "send-push", push({ "rpc:acepta_notificacion": { data: false } }), 200],
  ["sale bien", "delete-account", {}, 200],
  ["sesion invalida", "delete-account", { base: { sesion: { data: { user: null }, error: fallo("bad_jwt") } } }, 401],
  ["no se identifico hace poco", "delete-account", { bearer: sesion(3600) }, 403],
  ["tiene pagos recientes", "delete-account", { base: { "rpc:delete_user_data": { error: { code: "PT409", hint: "cuenta_con_ordenes" } } } }, 409],
  ["es la ultima cuenta de administrador", "delete-account", { base: { "rpc:delete_user_data": { error: { code: "22023" } } } }, 409],
  ["la cuenta de Auth ya no estaba", "delete-account", { base: { baja: { error: { status: 404 } } } }, 200],
  ["sale bien", "send-appointment-reminders", { base: { appointments: { data: [cita] } } }, 200],
  ["sale bien", "recompute-rankings", {}, 200],
  ["sale bien", "expire-confirmations", {}, 200],
  ["sale bien", "purge-verification-documents", { base: { seller_verification: { data: [verificacion] }, list: archivo } }, 200],
  ["conserva lo que otra solicitud en revision usa", "purge-verification-documents", {
    base: { seller_verification: { data: [verificacion, { ...verificacion, id: USUARIO, status: "pending" }] } },
  }, 200],
  ...(["send-appointment-reminders", "recompute-rankings", "expire-confirmations", "purge-verification-documents"] as const)
    .map((funcion): [string, Funcion, Escena, number] => ["quien llama no trae la llave", funcion, { bearer: "otra" }, 401]),
];

for (const [que, funcion, escena, estado] of CALLADAS) {
  Deno.test(`${funcion}: ${que}: no avisa`, async () => {
    const { respuesta, avisos } = await llamar(funcion, escena);
    assert.equal("status" in respuesta && respuesta.status, estado);
    assert.deepEqual(avisos, []);
  });
}

const FALLA_DE = Object.fromEntries(FALLAS.map(([, funcion, escena]) => [funcion, escena])) as Record<Funcion, Escena>;

for (const [funcion, escena] of Object.entries(FALLA_DE) as [Funcion, Escena][]) {
  Deno.test(`${funcion}: con Sentry caido contesta igual y sin esperarlo`, async () => {
    const normal = await llamar(funcion, escena);
    const colgado = (senal: AbortSignal) => new Promise<Response>((_, mal) => senal.addEventListener("abort", () => mal(senal.reason)));
    for (const sentry of [colgado, () => Promise.reject(new TypeError("sin red")), () => { throw new Error("truena"); }, () => Promise.resolve(new Response("", { status: 429 }))]) {
      const { respuesta, tardo, tardoElFondo, avisos } = await llamar(funcion, { ...escena, sentry });
      assert.equal(sinHora(respuesta), sinHora(normal.respuesta));
      assert.equal(avisos.length, 1, "no insiste");
      assert.ok(tardo < 1_000, `contesto en ${tardo} ms`);
      assert.ok(tardoElFondo < 2_500, `lo solto a los ${tardoElFondo} ms`);
      // Sin waitUntil, Supabase puede cortar el aviso a medias.
      if (sentry === colgado) assert.ok(tardoElFondo > 1_500, "el aviso se queda en el fondo");
    }
  });
}

Deno.test("con SENTRY_DSN ausente o mal escrita no manda nada y contesta igual", async () => {
  const { respuesta } = await llamar("expire-confirmations", FALLA_DE["expire-confirmations"]);
  for (const mala of [{ sin: ["SENTRY_DSN"] }, ...["", "hola", "https://sentry.test/42", "http://abc123@sentry.test/42", "https://abc123@sentry.test/", "https://abc123@sentry.test/42?x=1"].map((dsn) => ({ dsn }))]) {
    const otra = await llamar("expire-confirmations", { ...FALLA_DE["expire-confirmations"], ...mala });
    assert.deepEqual(otra.avisos, [], JSON.stringify(mala));
    assert.equal(sinHora(otra.respuesta), sinHora(respuesta));
  }
});

Deno.test("con espacios o un salto de linea de mas en SENTRY_DSN avisa igual", async () => {
  for (const dsn of [` ${DSN} `, `${DSN}\n`]) {
    const { avisos } = await llamar("expire-confirmations", { ...FALLA_DE["expire-confirmations"], dsn });
    assert.deepEqual(avisos.map(({ url }) => url), ["https://sentry.test/api/42/envelope/"], JSON.stringify(dsn));
  }
});

Deno.test("delete-account: lo que falla en la segunda pasada, ya contestado, tambien avisa", async () => {
  // La primera pasada no encuentra nada; la segunda no puede leer.
  let vez = 0;
  const base = { "rpc:archivos_de_la_cuenta": () => ++vez > 2 ? { error: fallo("57014") } : { data: [] } };
  const { respuesta, avisos } = await llamar("delete-account", { base });
  assert.equal("status" in respuesta && respuesta.status, 200);
  assert.deepEqual(avisos.map(({ evento }) => evento.message), ["delete-account: segunda_pasada"]);
});

/** El paso, el codigo y cuantos de cada aviso. */
const resumen = (avisos: Aviso[]) => avisos.map(({ evento }) => {
  const { tags, extra } = evento as { tags: Record<string, string>; extra: Record<string, number> };
  return [tags.paso, tags.codigo, extra.cuantos];
});

Deno.test("delete-account: si la segunda pasada truena, tambien avisa", async () => {
  let vez = 0;
  const base = { "rpc:archivos_de_la_cuenta": () => ({ data: ++vez > 2 ? [null] : [] }) };
  const { respuesta, avisos } = await llamar("delete-account", { base });
  assert.equal("status" in respuesta && respuesta.status, 200);
  assert.deepEqual(resumen(avisos), [["segunda_pasada", "TypeError", undefined]]);
});

Deno.test("purge-verification-documents: si no se leen las otras solicitudes de la persona, avisa con su codigo", async () => {
  // Primero las resueltas, luego la cuenta de las que no tienen estado y luego las otras.
  let vez = 0;
  const base = { seller_verification: () => ++vez === 3 ? { error: fallo("57014") } : { data: [verificacion] } };
  const { respuesta, avisos } = await llamar("purge-verification-documents", { base });
  assert.equal("status" in respuesta && respuesta.status, 500);
  assert.deepEqual(resumen(avisos), [["resueltas", "57014", undefined]]);
});

Deno.test("purge-verification-documents: si en la segunda pasada no se leen todas las solicitudes, avisa con su codigo", async () => {
  // La cuarta lectura: las tres primeras son de la primera pasada.
  let vez = 0;
  const base = { seller_verification: () => ++vez === 4 ? { error: fallo("57014") } : { data: [verificacion] } };
  const { respuesta, avisos } = await llamar("purge-verification-documents", { base });
  assert.equal("status" in respuesta && respuesta.status, 500);
  assert.deepEqual(resumen(avisos), [["sobrantes", "57014", undefined]]);
});

Deno.test("purge-verification-documents: si no se borran los documentos sobrantes, avisa", async () => {
  // La carpeta de una cuenta que ya no esta; lo demas que se lista es lo de dentro.
  let vez = 0;
  const base = {
    list: () => ({ data: ++vez === 1 ? [{ id: null, name: USUARIO }] : [{ id: OTRO, name: "ine.jpg", created_at: "2020-01-01T00:00:00Z" }] }),
    remove: { error: { message: TEXTO } },
  };
  const { respuesta, avisos } = await llamar("purge-verification-documents", { base });
  assert.equal("status" in respuesta && respuesta.status, 200);
  assert.deepEqual(resumen(avisos), [["borrar_documentos", undefined, 1]]);
});

Deno.test("el aviso dice si viene de staging, donde PAGOS_MODO es prueba", async () => {
  for (const [modo, entorno] of [["prueba", "staging"], ["produccion", "production"], ["", "production"]]) {
    const { avisos } = await llamar("expire-confirmations", { ...FALLA_DE["expire-confirmations"], modo });
    assert.deepEqual(avisos.map(({ evento }) => evento.environment), [entorno], modo);
  }
});
