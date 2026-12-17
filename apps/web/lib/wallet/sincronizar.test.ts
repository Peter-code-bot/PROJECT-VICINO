/**
 * Lo que sale de un fallo de sincronizacion de Wallet, por el codigo real de
 * la cola: el error que recibe Sentry, el `p_error` de wallet_job_terminar, el
 * `ultimo_error` del pase y el resumen que devuelve el cron. Nada de eso puede
 * llevar el nombre del cliente ni caracteres del token de APNs; si lleva el
 * estado HTTP y el codigo del error, que es lo que sirve para diagnosticar.
 *
 * Datos inventados: el nombre no es de nadie y los dominios .invalid no
 * resuelven. Google, APNs y Supabase son dobles: nada sale a la red.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";
import type { ClienteLealtad } from "@/types/loyalty.types";
import type { ConfigWallet } from "./config";

type Sincronizar = typeof import("./sincronizar");

const NOMBRE = "Zacarías Inventado Pérez";
const MEMBRESIA = "10000000-0000-4000-8000-000000000001";
const PASE = "50000000-0000-4000-8000-000000000001";
const TOKEN_A = createHash("sha256").update("dispositivo-a").digest("hex");
const TOKEN_B = createHash("sha256").update("dispositivo-b").digest("hex");

const snapshot = {
  membership: {
    id: MEMBRESIA,
    public_id: "vl_0123456789abcdef0123456789abcdef",
    status: "activa",
    sellos_disponibles: 3,
    sellos_totales: 8,
    premios_canjeados: 1,
    wallet_version: 4,
    version_aceptada: 2,
    created_at: "2026-10-20T00:00:00+00:00",
  },
  program: {
    id: "20000000-0000-4000-8000-000000000001",
    nombre: "Tarjeta de prueba",
    premio: "1 café",
    meta_sellos: 5,
    condiciones: null,
    color: "#1F5A4E",
    plantilla: "sellos",
    status: "activo",
    version_actual: 2,
  },
  cliente: { id: "30000000-0000-4000-8000-000000000001", nombre: NOMBRE },
  negocio: { id: "40000000-0000-4000-8000-000000000001", nombre: "Negocio de prueba", foto: null },
};

const trabajo = {
  id: 7,
  membership_id: MEMBRESIA,
  version: 4,
  status: "procesando",
  intentos: 1,
  siguiente_intento_at: "2026-12-06T00:00:00+00:00",
  ultimo_error: null,
  created_at: "2026-12-06T00:00:00+00:00",
  updated_at: "2026-12-06T00:00:00+00:00",
};

function pase(proveedor: "apple" | "google"): Fila {
  return {
    id: PASE,
    membership_id: MEMBRESIA,
    proveedor,
    serial_number: `vicino-${MEMBRESIA}`,
    authentication_token: null,
    class_id: null,
    object_id: proveedor === "google" ? `3388000000012345678.vicino-m-${MEMBRESIA}` : null,
    version_deseada: 3,
    version_sincronizada: 3,
    emitido_at: null,
    guardado_at: null,
    ultimo_error: null,
    ultimo_error_at: null,
    created_at: "2026-12-06T00:00:00+00:00",
    updated_at: "2026-12-06T00:00:00+00:00",
  };
}

/** La base: un trabajo en la cola, el snapshot de la membresia y las tablas dadas. */
function baseDeDatos(tablas: Record<string, Fila[]>) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas,
    rpc: {
      wallet_jobs_tomar: () => ({ status: 200, body: [trabajo] }),
      wallet_snapshot_membresia: () => ({ status: 200, body: snapshot }),
      wallet_job_terminar: () => ({ status: 200, body: null }),
    },
  });
  return { admin: cliente as unknown as ClienteLealtad, peticiones };
}

const cuerpoDe = (peticiones: Array<{ recurso: string; cuerpo?: unknown }>, recurso: string, campo: string): unknown[] =>
  peticiones
    .filter((p) => p.recurso === recurso && typeof p.cuerpo === "object" && p.cuerpo !== null && campo in p.cuerpo)
    .map((p) => (p.cuerpo as Record<string, unknown>)[campo]);

/** Todo lo que sale hacia Sentry, hacia la base y en el resumen, en un solo texto. */
function loQueSale(sentry: ReturnType<typeof sentryEspia>, peticiones: Array<{ url: string; cuerpo?: unknown }>, resumen: unknown): string {
  return JSON.stringify({
    sentry: sentry.captureException.llamadas.map(([error, contexto]) => [error instanceof Error ? error.message : error, contexto]),
    base: peticiones.map((p) => [p.url, p.cuerpo]),
    resumen,
  });
}

test("un error de Google Wallet que repite el nombre del cliente no lo lleva a Sentry, a la base ni al resumen", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const config: ConfigWallet = {
    apple: null,
    google: { issuerId: "3388000000012345678", serviceAccountEmail: "wallet@emisor.invalid", privateKey },
    siteUrl: "https://vicino.invalid",
  };
  // La clase se lee y se actualiza bien; el PATCH del objeto (el que lleva
  // accountName) contesta un error de validacion que repite el nombre.
  const fetchGoogle = async (entrada: RequestInfo | URL): Promise<Response> => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "acceso-de-prueba", expires_in: 3600 });
    if (!url.includes("/loyaltyObject/")) return Response.json({});
    return Response.json(
      {
        error: {
          code: 400,
          message: `Invalid value for accountName: ${NOMBRE}`,
          errors: [{ message: `Invalid value for accountName: ${NOMBRE}`, domain: "global", reason: "invalid" }],
          status: "INVALID_ARGUMENT",
        },
      },
      { status: 400 },
    );
  };
  const sentry = sentryEspia();
  const { admin, peticiones } = baseDeDatos({ wallet_passes: [pase("google")] });
  const sincronizar = await cargarReal<Sincronizar>("lib/wallet/sincronizar.ts", {
    stubs: { "@sentry/nextjs": sentry },
    globales: { fetch: fetchGoogle },
  });

  const resumen = await sincronizar.procesarTrabajosWallet(admin, config);

  assert.equal(resumen.fallidos, 1);
  assert.equal(sentry.captureException.llamadas.length, 1);
  const sale = loQueSale(sentry, peticiones, resumen);
  assert.ok(!sale.includes("Inventado"), `el nombre del cliente salio: ${sale}`);
  // Lo que sirve para diagnosticar si llega.
  const esperado = "Google Wallet actualizar objeto: HTTP 400 INVALID_ARGUMENT (invalid)";
  const [error] = sentry.captureException.llamadas[0]!;
  assert.ok(error instanceof Error);
  assert.equal(error.message, `google: ${esperado}`);
  assert.deepEqual(cuerpoDe(peticiones, "rpc/wallet_job_terminar", "p_error"), [`google: ${esperado}`]);
  assert.deepEqual(cuerpoDe(peticiones, "wallet_passes", "ultimo_error"), [esperado]);
});

type RespuestaApns = { estado: number; cuerpo: string } | Error;

/** Una peticion HTTP/2 a APNs que contesta lo que se le diga al cerrar el envio. */
class PeticionApnsFalsa extends EventEmitter {
  private readonly respuesta: RespuestaApns;

  constructor(respuesta: RespuestaApns) {
    super();
    this.respuesta = respuesta;
  }

  setEncoding(): void {}

  close(): void {}

  end(): void {
    setImmediate(() => {
      if (this.respuesta instanceof Error) {
        this.emit("error", this.respuesta);
        return;
      }
      this.emit("response", { ":status": this.respuesta.estado });
      this.emit("data", this.respuesta.cuerpo);
      this.emit("end");
    });
  }
}

/** Doble de node:http2: la sesion conecta y cada token contesta lo suyo. */
function http2Falso(respuestas: Record<string, RespuestaApns>) {
  const connect = () => {
    const sesion = Object.assign(new EventEmitter(), {
      request(cabeceras: Record<string, string>) {
        const token = String(cabeceras[":path"]).replace("/3/device/", "");
        const respuesta = respuestas[token];
        if (!respuesta) throw new Error(`token sin respuesta en la prueba`);
        return new PeticionApnsFalsa(respuesta);
      },
      close(): void {},
    });
    setImmediate(() => sesion.emit("connect"));
    return sesion;
  };
  return { default: { connect } };
}

/** Cualquier trozo de 8 caracteres del token: el mensaje viejo copiaba los 8 primeros. */
function trozoDelToken(texto: string, token: string): string | null {
  for (let i = 0; i + 8 <= token.length; i += 1) {
    if (texto.includes(token.slice(i, i + 8))) return token.slice(i, i + 8);
  }
  return null;
}

/** Apple con valores de prueba: el doble de node:http2 no los usa. */
const configApple: ConfigWallet = {
  apple: {
    passTypeId: "pass.vicino.invalid",
    teamId: "EQUIPO0001",
    signerCert: "certificado-de-prueba",
    signerKey: "llave-de-prueba",
    wwdr: "wwdr-de-prueba",
  },
  google: null,
  siteUrl: "https://vicino.invalid",
};

test("un fallo de APNs no lleva caracteres del token a Sentry, a la base ni al resumen", async () => {
  const sentry = sentryEspia();
  const { admin, peticiones } = baseDeDatos({
    wallet_passes: [pase("apple")],
    apple_device_registrations: [
      { device_library_identifier: "dispositivo-a", push_token: TOKEN_A },
      { device_library_identifier: "dispositivo-b", push_token: TOKEN_B },
    ],
  });
  const sincronizar = await cargarReal<Sincronizar>("lib/wallet/sincronizar.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "node:http2": http2Falso({
        [TOKEN_A]: { estado: 500, cuerpo: JSON.stringify({ reason: "InternalServerError" }) },
        [TOKEN_B]: new Error("Stream closed with error code NGHTTP2_REFUSED_STREAM"),
      }),
    },
  });

  const resumen = await sincronizar.procesarTrabajosWallet(admin, configApple);

  assert.equal(resumen.fallidos, 1);
  assert.equal(sentry.captureException.llamadas.length, 1);
  const sale = loQueSale(sentry, peticiones, resumen);
  for (const token of [TOKEN_A, TOKEN_B]) {
    const trozo = trozoDelToken(sale, token);
    assert.equal(trozo, null, `salio un trozo del token de APNs (${trozo}): ${sale}`);
  }
  // Cual de los tokens fallo y como, sin copiarlo.
  const esperado = "APNs: token 1 de 2: HTTP 500 InternalServerError; token 2 de 2: Stream closed with error code NGHTTP2_REFUSED_STREAM";
  const [error] = sentry.captureException.llamadas[0]!;
  assert.ok(error instanceof Error);
  assert.equal(error.message, `apple: ${esperado}`);
  assert.deepEqual(cuerpoDe(peticiones, "rpc/wallet_job_terminar", "p_error"), [`apple: ${esperado}`]);
  assert.deepEqual(cuerpoDe(peticiones, "wallet_passes", "ultimo_error").filter((v) => v !== null), [esperado]);
});

test("un motivo de APNs que no es de los que documenta Apple no entra al mensaje", async () => {
  // Un trozo del token que empieza con letra tiene forma de identificador:
  // solo lo frena la lista cerrada de motivos.
  const trozoConForma = TOKEN_A.slice(0, 32);
  assert.match(trozoConForma, /^[A-Za-z][A-Za-z0-9_]*$/, "la prueba necesita un trozo con forma de identificador");
  const sentry = sentryEspia();
  const { admin, peticiones } = baseDeDatos({
    wallet_passes: [pase("apple")],
    apple_device_registrations: [
      { device_library_identifier: "dispositivo-a", push_token: TOKEN_A },
      { device_library_identifier: "dispositivo-b", push_token: TOKEN_B },
    ],
  });
  // El motivo lo escribe quien contesta. Si repite un trozo del token o es
  // una frase, se queda fuera y el mensaje dice solo el estado HTTP.
  const sincronizar = await cargarReal<Sincronizar>("lib/wallet/sincronizar.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "node:http2": http2Falso({
        [TOKEN_A]: { estado: 500, cuerpo: JSON.stringify({ reason: trozoConForma }) },
        [TOKEN_B]: { estado: 400, cuerpo: JSON.stringify({ reason: "Bad device token" }) },
      }),
    },
  });

  const resumen = await sincronizar.procesarTrabajosWallet(admin, configApple);

  assert.equal(resumen.fallidos, 1);
  assert.equal(sentry.captureException.llamadas.length, 1);
  // Un 400 con un motivo desconocido no es un token invalido: no se borra.
  assert.ok(!peticiones.some((p) => p.metodo === "DELETE"), "se borro un registro de APNs");
  const sale = loQueSale(sentry, peticiones, resumen);
  const trozo = trozoDelToken(sale, TOKEN_A);
  assert.equal(trozo, null, `salio un trozo del token de APNs (${trozo}): ${sale}`);
  const esperado = "APNs: token 1 de 2: HTTP 500; token 2 de 2: HTTP 400";
  const [error] = sentry.captureException.llamadas[0]!;
  assert.ok(error instanceof Error);
  assert.equal(error.message, `apple: ${esperado}`);
  assert.deepEqual(cuerpoDe(peticiones, "rpc/wallet_job_terminar", "p_error"), [`apple: ${esperado}`]);
});
