import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { cargarReal } from "../../pruebas/cargar-real";
import { verificarJwtRs256 } from "./jwt";
import type { SnapshotMembresia } from "@/lib/lealtad/esquemas";

type Api = typeof import("./api");

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const config = { issuerId: "3388000000012345678", serviceAccountEmail: "wallet@vicino.iam.gserviceaccount.com", privateKey };
const snapshot: SnapshotMembresia = {
  membership: {
    id: "10000000-0000-4000-8000-000000000001",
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
    nombre: "Tarjeta Strudel",
    premio: "1 café americano",
    meta_sellos: 5,
    condiciones: "Solo en sucursal",
    color: "#1F5A4E",
    plantilla: "sellos",
    status: "activo",
    version_actual: 2,
  },
  cliente: { id: "30000000-0000-4000-8000-000000000001", nombre: "Beto" },
  negocio: { id: "40000000-0000-4000-8000-000000000001", nombre: "Café Strudel", foto: null },
};

test("ids por programa y membresia con el prefijo del emisor", async () => {
  const api = await cargarReal<Api>("lib/wallet/google/api.ts");
  const ids = api.idsGoogle(config, snapshot.program.id, snapshot.membership.id);
  assert.equal(ids.classId, `${config.issuerId}.vicino-p-${snapshot.program.id}`);
  assert.equal(ids.objectId, `${config.issuerId}.vicino-m-${snapshot.membership.id}`);
  assert.match(ids.classId, /^[0-9]+\.[a-zA-Z0-9._-]+$/);
});

test("el objeto lleva el saldo, el QR opaco y el titular; nada de correo ni ids internos", async () => {
  const api = await cargarReal<Api>("lib/wallet/google/api.ts");
  const ids = api.idsGoogle(config, snapshot.program.id, snapshot.membership.id);
  const objeto = api.cuerpoObjetoGoogle(snapshot, ids);
  assert.equal(objeto.state, "ACTIVE");
  assert.equal(objeto.accountName, "Beto");
  assert.equal(objeto.accountId, snapshot.membership.public_id);
  assert.deepEqual(objeto.loyaltyPoints, { label: "Sellos", balance: { int: 3 } });
  assert.equal(objeto.barcode.value, snapshot.membership.public_id);
  assert.ok(!JSON.stringify(objeto).includes(snapshot.cliente.id), "el id del perfil no viaja al pase");
  const clase = api.cuerpoClaseGoogle(snapshot, ids, "https://vicinomarket.com");
  assert.equal(clase.programName, "Café Strudel · Tarjeta Strudel");
  assert.equal(clase.hexBackgroundColor, "#1F5A4E");
  assert.equal(clase.programLogo.sourceUri.uri, "https://vicinomarket.com/vicino-logo.png");
});

test("el objeto cuenta con la meta que se cobra; si la base no la manda, con la vigente", async () => {
  const api = await cargarReal<Api>("lib/wallet/google/api.ts");
  const ids = api.idsGoogle(config, snapshot.program.id, snapshot.membership.id);
  const progreso = (con: SnapshotMembresia) => {
    const objeto = api.cuerpoObjetoGoogle(con, ids);
    return [objeto.secondaryLoyaltyPoints.balance.int, objeto.textModulesData.find((m) => m.id === "progreso")?.body];
  };
  const subida = { ...snapshot, program: { ...snapshot.program, meta_sellos: 10 } };
  assert.deepEqual(progreso({ ...subida, meta_canje: 5 }), [5, "3 de 5 sellos"]);
  assert.deepEqual(progreso(subida), [10, "3 de 10 sellos"]);
});

// Datos inventados: el nombre no es de nadie y el dominio .invalid no resuelve.
const NOMBRE = "Zacarías Inventado Pérez";
const configPrueba = { ...config, serviceAccountEmail: "wallet@emisor.invalid" };

/** El token de OAuth sale bien; la API de Wallet contesta lo que diga `api`. */
function fetchDeGoogle(api: () => Response) {
  return async (entrada: RequestInfo | URL): Promise<Response> => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "acceso-de-prueba", expires_in: 3600 });
    return api();
  };
}

test("un error de Google deja en el mensaje el estado HTTP y sus codigos, nunca el cuerpo (que puede repetir el nombre del cliente)", async () => {
  const casos: Array<{ caso: string; respuesta: () => Response; mensaje: string }> = [
    {
      caso: "error de validacion que repite el accountName en su texto",
      respuesta: () =>
        Response.json(
          {
            error: {
              code: 400,
              message: `Invalid value for accountName: ${NOMBRE}`,
              errors: [{ message: `Invalid value for accountName: ${NOMBRE}`, domain: "global", reason: "invalid" }],
              status: "INVALID_ARGUMENT",
            },
          },
          { status: 400 },
        ),
      mensaje: "Google Wallet actualizar objeto: HTTP 400 INVALID_ARGUMENT (invalid)",
    },
    {
      caso: "el motivo que separa una API apagada de una cuenta sin permiso",
      respuesta: () =>
        Response.json(
          {
            error: {
              code: 403,
              message: "Google Wallet API has not been used in project 123 before or it is disabled.",
              status: "PERMISSION_DENIED",
              details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED", domain: "googleapis.com" }],
            },
          },
          { status: 403 },
        ),
      mensaje: "Google Wallet actualizar objeto: HTTP 403 PERMISSION_DENIED (SERVICE_DISABLED)",
    },
    {
      caso: "un estado que no es de los de Google y un motivo con forma de frase no se copian",
      respuesta: () => Response.json({ error: { status: NOMBRE, errors: [{ reason: `nombre ${NOMBRE}` }] } }, { status: 400 }),
      mensaje: "Google Wallet actualizar objeto: HTTP 400",
    },
    {
      caso: "cuerpo que no es JSON",
      respuesta: () => new Response(`Bad Request: accountName ${NOMBRE}`, { status: 502, headers: { "Content-Type": "text/plain" } }),
      mensaje: "Google Wallet actualizar objeto: HTTP 502",
    },
  ];
  const conNombre: SnapshotMembresia = { ...snapshot, cliente: { ...snapshot.cliente, nombre: NOMBRE } };
  for (const { caso, respuesta, mensaje } of casos) {
    const api = await cargarReal<Api>("lib/wallet/google/api.ts", { globales: { fetch: fetchDeGoogle(respuesta) } });
    const ids = api.idsGoogle(configPrueba, snapshot.program.id, snapshot.membership.id);
    await assert.rejects(api.actualizarObjetoGoogle(configPrueba, conNombre, ids), (error: unknown) => {
      assert.ok(error instanceof Error, caso);
      assert.equal(error.message, mensaje, caso);
      return true;
    });
  }
});

test("el enlace de guardado es un JWT skinny firmado por la cuenta de servicio", async () => {
  const api = await cargarReal<Api>("lib/wallet/google/api.ts");
  const url = api.enlaceGuardarGoogle(config, "3388.vicino-m-x", "https://vicinomarket.com", 1_700_000_000_000);
  assert.ok(url.startsWith("https://pay.google.com/gp/v/save/"));
  const payload = verificarJwtRs256(url.slice("https://pay.google.com/gp/v/save/".length), publicKey);
  assert.deepEqual(payload, {
    iss: config.serviceAccountEmail,
    aud: "google",
    typ: "savetowallet",
    iat: 1_700_000_000,
    origins: ["https://vicinomarket.com"],
    payload: { loyaltyObjects: [{ id: "3388.vicino-m-x" }] },
  });
});
