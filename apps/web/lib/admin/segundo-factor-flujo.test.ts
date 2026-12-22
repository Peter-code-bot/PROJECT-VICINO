/**
 * Los pasos del segundo factor contra una API de MFA falsa: el orden de las
 * llamadas (quitar los colgados ANTES de inscribir), qué se ignora, qué para
 * el flujo y que nada se manda sin un código completo.
 *
 *   cd apps/web && node --import tsx --test lib/admin/segundo-factor-flujo.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarEstado, prepararInscripcion, verificarCodigo, type ApiMfa } from "./segundo-factor-flujo";
import type { FactorMfa } from "./segundo-factor";

const AHORA = new Date("2026-12-14T16:05:03.456Z");
const SVG = '<svg width="10" height="10" xmlns="http://www.w3.org/2000/svg"><rect style="fill:black;stroke:none" width="1" height="1"/></svg>';
const CLAVE = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const URI = `otpauth://totp/vicinomarket.com:admin%40vicino.mx?algorithm=SHA1&digits=6&issuer=vicinomarket.com&period=30&secret=${CLAVE}`;

const totp = (id: string, status: "verified" | "unverified"): FactorMfa => ({
  id,
  factor_type: "totp",
  status,
  friendly_name: `Autenticador ${id}`,
  created_at: "2026-12-01T10:00:00Z",
});

const errorAuth = (code: string | undefined, status: number, name = "AuthApiError") =>
  Object.assign(new Error("mensaje interno de GoTrue"), { name, code, status });

interface Config {
  nivel?: string | null;
  factores?: FactorMfa[];
  errorNivel?: unknown;
  errorFactores?: unknown;
  /** factorId -> error al quitarlo. */
  errorQuitar?: Record<string, unknown>;
  errorInscribir?: unknown;
  inscrito?: { id: string; totp: { qr_code: string; secret: string; uri: string } };
  errorVerificar?: unknown;
  /** Métodos que se quedan colgados para siempre. */
  colgar?: Array<keyof ApiMfa>;
  /** Método que lanza en vez de devolver { error }. */
  lanzar?: keyof ApiMfa;
}

function apiFalsa(config: Config = {}) {
  const llamadas: Array<{ metodo: keyof ApiMfa; args?: unknown }> = [];
  const responder = <T>(metodo: keyof ApiMfa, args: unknown, respuesta: () => T): Promise<T> => {
    llamadas.push({ metodo, args });
    if (config.colgar?.includes(metodo)) return new Promise<T>(() => {});
    if (config.lanzar === metodo) return Promise.reject(new TypeError("fallo de programacion"));
    return Promise.resolve(respuesta());
  };
  const api: ApiMfa = {
    getAuthenticatorAssuranceLevel: () =>
      responder("getAuthenticatorAssuranceLevel", undefined, () =>
        config.errorNivel ? { data: null, error: config.errorNivel } : { data: { currentLevel: config.nivel ?? "aal1" }, error: null },
      ),
    listFactors: () =>
      responder("listFactors", undefined, () =>
        config.errorFactores ? { data: null, error: config.errorFactores } : { data: { all: config.factores ?? [] }, error: null },
      ),
    unenroll: (args) =>
      responder("unenroll", args, () => {
        const error = config.errorQuitar?.[args.factorId];
        return error ? { data: null, error } : { data: { id: args.factorId }, error: null };
      }),
    enroll: (args) =>
      responder("enroll", args, () =>
        config.errorInscribir
          ? { data: null, error: config.errorInscribir }
          : { data: config.inscrito ?? { id: "nuevo", totp: { qr_code: `data:image/svg+xml;utf-8,${SVG}`, secret: CLAVE, uri: URI } }, error: null },
      ),
    challengeAndVerify: (args) =>
      responder("challengeAndVerify", args, () =>
        config.errorVerificar ? { data: null, error: config.errorVerificar } : { data: {}, error: null },
      ),
  };
  return { api, llamadas, metodos: () => llamadas.map((l) => l.metodo) };
}

// ---------------------------------------------------------------- cargar

test("con la sesion en aal2 no hace falta ni pedir los factores", async () => {
  const { api, metodos } = apiFalsa({ nivel: "aal2", factores: [totp("a", "verified")] });
  assert.deepEqual(await cargarEstado(api), { ok: true, pantalla: { tipo: "verificada" } });
  assert.deepEqual(metodos(), ["getAuthenticatorAssuranceLevel"]);
});

test("con un TOTP verificado y aal1 toca el reto", async () => {
  const { api } = apiFalsa({ factores: [totp("a", "verified")] });
  const estado = await cargarEstado(api);
  assert.equal(estado.ok && estado.pantalla.tipo, "reto");
});

test("sin sesion, el fallo es de sesion y no se reporta", async () => {
  const { api } = apiFalsa({ errorFactores: errorAuth(undefined, 400, "AuthSessionMissingError") });
  const estado = await cargarEstado(api);
  assert.equal(estado.ok, false);
  assert.equal(!estado.ok && estado.fallo.motivo, "sesion");
  assert.equal(!estado.ok && estado.fallo.reportar, false);
});

test("un fallo al leer el nivel corta antes de pedir los factores", async () => {
  const { api, metodos } = apiFalsa({ errorNivel: errorAuth(undefined, 503, "AuthRetryableFetchError") });
  const estado = await cargarEstado(api);
  assert.equal(!estado.ok && estado.fallo.motivo, "red");
  assert.deepEqual(metodos(), ["getAuthenticatorAssuranceLevel"]);
});

test("una llamada colgada no deja la pantalla cargando para siempre", async () => {
  const { api } = apiFalsa({ colgar: ["listFactors"] });
  const estado = await cargarEstado(api, 20);
  assert.equal(!estado.ok && estado.fallo.motivo, "tope");
});

test("una excepcion inesperada se convierte en un fallo que si se reporta", async () => {
  const { api } = apiFalsa({ lanzar: "getAuthenticatorAssuranceLevel" });
  const estado = await cargarEstado(api);
  assert.equal(!estado.ok && estado.fallo.motivo, "desconocido");
  assert.equal(!estado.ok && estado.fallo.reportar, true);
});

// ---------------------------------------------------------------- preparar

test("quita los TOTP colgados, uno a uno, ANTES de inscribir el nuevo", async () => {
  const telefono: FactorMfa = { id: "tel", factor_type: "phone", status: "unverified" };
  const { api, llamadas } = apiFalsa({ factores: [totp("viejo-1", "unverified"), telefono, totp("viejo-2", "unverified")] });
  const preparacion = await prepararInscripcion(api, AHORA);

  const escrituras = llamadas.filter((l) => l.metodo === "unenroll" || l.metodo === "enroll");
  assert.deepEqual(escrituras, [
    { metodo: "unenroll", args: { factorId: "viejo-1" } },
    { metodo: "unenroll", args: { factorId: "viejo-2" } },
    { metodo: "enroll", args: { factorType: "totp", friendlyName: "Autenticador 2026-12-14 16:05:03 UTC" } },
  ]);
  assert.equal(preparacion.tipo, "lista");
  if (preparacion.tipo !== "lista") return;
  assert.equal(preparacion.factorId, "nuevo");
  assert.equal(preparacion.secreto, CLAVE);
  assert.equal(preparacion.enlace, URI);
  assert.ok(preparacion.qr?.startsWith("data:image/svg+xml;charset=utf-8,%3Csvg"));
});

test("un colgado que ya no existe no frena la inscripcion", async () => {
  const { api, metodos } = apiFalsa({
    factores: [totp("ya-borrado", "unverified")],
    errorQuitar: { "ya-borrado": errorAuth("mfa_factor_not_found", 404) },
  });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo, "lista");
  assert.ok(metodos().includes("enroll"));
});

test("cualquier otro fallo al quitar un colgado para todo: no se inscribe nada", async () => {
  const { api, metodos } = apiFalsa({
    factores: [totp("a", "unverified"), totp("b", "unverified")],
    errorQuitar: { a: errorAuth(undefined, 0, "AuthRetryableFetchError") },
  });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo, "fallo");
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.motivo, "red");
  assert.deepEqual(metodos().filter((m) => m === "unenroll" || m === "enroll"), ["unenroll"]);
});

test("si mientras tanto aparecio un factor verificado (otra pestana), no se inscribe otro", async () => {
  const { api, metodos } = apiFalsa({ factores: [totp("colgado", "unverified"), totp("bueno", "verified")] });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo === "cambio" && preparacion.pantalla.tipo, "reto");
  assert.ok(!metodos().includes("unenroll") && !metodos().includes("enroll"));
});

test("si la sesion ya es aal2 tampoco se inscribe", async () => {
  const { api, metodos } = apiFalsa({ nivel: "aal2" });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo === "cambio" && preparacion.pantalla.tipo, "verificada");
  assert.ok(!metodos().includes("enroll"));
});

test("un fallo al leer el estado se cuenta como fallo de preparar", async () => {
  const { api } = apiFalsa({ errorFactores: errorAuth("algo_raro", 500) });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo, "fallo");
  assert.match(preparacion.tipo === "fallo" ? preparacion.fallo.mensaje : "", /preparar/);
});

test("si Supabase no deja inscribir TOTP se dice y se reporta", async () => {
  const { api } = apiFalsa({ errorInscribir: errorAuth("mfa_totp_enroll_not_enabled", 422) });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.motivo, "no_disponible");
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.reportar, true);
});

test("una respuesta de inscripcion sin clave valida es un fallo inesperado", async () => {
  const { api } = apiFalsa({ inscrito: { id: "nuevo", totp: { qr_code: SVG, secret: "no-es-base32!", uri: URI } } });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.motivo, "desconocido");
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.reportar, true);
});

test("sin un QR utilizable se sigue adelante: la clave se puede escribir a mano", async () => {
  const { api } = apiFalsa({ inscrito: { id: "nuevo", totp: { qr_code: "https://evil.example/qr.png", secret: CLAVE, uri: "javascript:alert(1)" } } });
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.equal(preparacion.tipo, "lista");
  assert.equal(preparacion.tipo === "lista" && preparacion.qr, null);
  assert.equal(preparacion.tipo === "lista" && preparacion.enlace, null);
});

test("una inscripcion colgada acaba en tope", async () => {
  const { api } = apiFalsa({ colgar: ["enroll"] });
  const preparacion = await prepararInscripcion(api, AHORA, 20);
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.motivo, "tope");
});

// ---------------------------------------------------------------- verificar

test("sin seis digitos no se llama a Supabase", async () => {
  for (const codigo of ["", "12345", "1234567", "12a456"]) {
    const { api, llamadas } = apiFalsa();
    const resultado = await verificarCodigo(api, "f1", codigo);
    assert.equal(!resultado.ok && resultado.fallo.motivo, "formato", codigo);
    assert.equal(llamadas.length, 0, codigo);
  }
});

test("con seis digitos se reta y verifica ese factor con ese codigo", async () => {
  const { api, llamadas } = apiFalsa();
  assert.deepEqual(await verificarCodigo(api, "f1", "123456"), { ok: true });
  assert.deepEqual(llamadas, [{ metodo: "challengeAndVerify", args: { factorId: "f1", code: "123456" } }]);
});

test("un codigo equivocado vuelve como fallo de codigo, sin reporte", async () => {
  const { api, metodos } = apiFalsa({ errorVerificar: errorAuth("mfa_verification_failed", 422) });
  const resultado = await verificarCodigo(api, "f1", "123456");
  assert.equal(!resultado.ok && resultado.fallo.motivo, "codigo");
  assert.equal(!resultado.ok && resultado.fallo.reportar, false);
  // La respuesta llegó: no hay nada que volver a leer.
  assert.deepEqual(metodos(), ["challengeAndVerify"]);
});

test("el factor borrado mientras se escribia el codigo pide empezar de nuevo", async () => {
  const { api } = apiFalsa({ errorVerificar: errorAuth("mfa_factor_not_found", 404) });
  const resultado = await verificarCodigo(api, "f1", "123456");
  assert.equal(!resultado.ok && resultado.fallo.motivo, "factor_perdido");
  assert.match(!resultado.ok ? resultado.fallo.mensaje : "", /Empieza de nuevo/);
});

test("una verificacion colgada acaba en tope", async () => {
  const { api, metodos } = apiFalsa({ colgar: ["challengeAndVerify"] });
  const resultado = await verificarCodigo(api, "f1", "123456", 20);
  assert.equal(!resultado.ok && resultado.fallo.motivo, "tope");
  // Antes de decir que tardó demasiado se mira si la sesión ya subió.
  assert.deepEqual(metodos(), ["challengeAndVerify", "getAuthenticatorAssuranceLevel"]);
});

test("si la verificacion termina despues del tope y la sesion ya es aal2, vale", async () => {
  // Como en supabase-js: la verificación tiene tomado el candado de la sesión,
  // así que leer el nivel espera a que termine.
  let nivel = "aal1";
  let candado: Promise<void> = Promise.resolve();
  const api: ApiMfa = {
    ...apiFalsa().api,
    challengeAndVerify: async () => {
      candado = new Promise<void>((listo) => setTimeout(listo, 130)).then(() => {
        nivel = "aal2";
      });
      await candado;
      return { data: {}, error: null };
    },
    getAuthenticatorAssuranceLevel: async () => {
      await candado;
      return { data: { currentLevel: nivel }, error: null };
    },
  };
  assert.deepEqual(await verificarCodigo(api, "f1", "123456", 100), { ok: true });
});

test("si tras el tope tampoco se puede leer el nivel, queda el aviso del tope", async () => {
  const sinNivel: Config[] = [
    { colgar: ["challengeAndVerify", "getAuthenticatorAssuranceLevel"] },
    { colgar: ["challengeAndVerify"], lanzar: "getAuthenticatorAssuranceLevel" },
    { colgar: ["challengeAndVerify"], errorNivel: errorAuth(undefined, 0, "AuthRetryableFetchError") },
  ];
  for (const config of sinNivel) {
    const resultado = await verificarCodigo(apiFalsa(config).api, "f1", "123456", 20);
    assert.equal(!resultado.ok && resultado.fallo.motivo, "tope");
  }
});
