/**
 * Los pasos del segundo factor contra una API de MFA falsa: el orden de las
 * llamadas (quitar los colgados ANTES de inscribir), qué se ignora, qué para
 * el flujo y que nada se manda sin un código completo.
 *
 *   cd apps/web && node --import tsx --test lib/admin/segundo-factor-flujo.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { cargarEstado, prepararInscripcion, quitarFactores, verificarCodigo, type ApiMfa } from "./segundo-factor-flujo";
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
  assert.deepEqual(metodos(), ["challengeAndVerify"]);
});

const espera = (ms: number) => new Promise<void>((listo) => setTimeout(listo, ms));

/** Verificar son dos peticiones, el reto y el código: cualquiera de las dos puede ser la lenta. */
function apiLenta(retoMs: number, verificarMs: number, final: () => { error: unknown }) {
  const api: ApiMfa = {
    ...apiFalsa().api,
    challengeAndVerify: async () => {
      await espera(retoMs);
      await espera(verificarMs);
      return { data: null, ...final() };
    },
  };
  return api;
}

test("una verificacion que termina bien despues del tope se avisa, sea lento el reto o la verificacion", async () => {
  for (const [retoMs, verificarMs] of [
    [120, 10],
    [10, 120],
  ] as const) {
    const resultado = await verificarCodigo(apiLenta(retoMs, verificarMs, () => ({ error: null })), "f1", "123456", 40);
    assert.equal(!resultado.ok && resultado.fallo.motivo, "tope", `reto ${retoMs}`);
    assert.equal(!resultado.ok && (await resultado.tarde), true, `reto ${retoMs}`);
  }
});

test("si despues del tope el codigo no vale o la llamada se rompe, no se da por verificada", async () => {
  const finales = [
    () => ({ error: errorAuth("mfa_verification_failed", 422) }),
    () => {
      throw new TypeError("fallo de programacion");
    },
  ];
  for (const final of finales) {
    const resultado = await verificarCodigo(apiLenta(10, 60, final), "f1", "123456", 30);
    assert.equal(!resultado.ok && resultado.fallo.motivo, "tope");
    assert.equal(!resultado.ok && (await resultado.tarde), false);
  }
});

test("sin tope no queda nada pendiente", async () => {
  const resultado = await verificarCodigo(apiFalsa({ errorVerificar: errorAuth("mfa_verification_failed", 422) }).api, "f1", "123456");
  assert.equal(!resultado.ok && resultado.tarde, undefined);
});

// ---------------------------------- otro QR con una verificación viva

test("con una verificacion viva no se lee ni se quita nada: si no acaba, tope", async () => {
  const { api: base, metodos } = apiFalsa({ factores: [totp("f1", "unverified")] });
  const api: ApiMfa = {
    ...base,
    // El primer intento no acaba nunca. Que acabe el segundo no cambia nada.
    challengeAndVerify: ({ code }) =>
      code === "123456" ? new Promise(() => {}) : Promise.resolve({ data: null, error: errorAuth("mfa_verification_failed", 422) }),
  };
  await verificarCodigo(api, "f1", "123456", 10);
  await verificarCodigo(api, "f1", "654321", 10);
  const preparacion = await prepararInscripcion(api, AHORA, 20);
  assert.equal(preparacion.tipo === "fallo" && preparacion.fallo.motivo, "tope");
  assert.deepEqual(metodos(), []);
});

/**
 * supabase-js de verdad contra un servidor falso con f1 sin verificar, un reto
 * lento y cualquier código por bueno. Tiene que ser el de verdad: no pone en
 * fila el borrado de un factor, y la lista de factores puede llegar después de
 * una verificación que aún no recoge.
 */
function clienteReal() {
  const VENCE = 4_102_444_800;
  const sesion = (aal: string) => ({
    access_token: `e30.${Buffer.from(JSON.stringify({ aal, exp: VENCE })).toString("base64url")}.ZmlybWE`,
    refresh_token: "r",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: VENCE,
    user: { id: "u1" },
  });
  const guardado = new Map([["sf", JSON.stringify(sesion("aal1"))]]);
  let factores = [totp("f1", "unverified")];
  const servidor: typeof fetch = async (entrada, opciones) => {
    const responder = (cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { headers: { "content-type": "application/json" } });
    switch (`${opciones?.method ?? "GET"} ${new URL(String(entrada)).pathname}`) {
      case "POST /auth/v1/factors/f1/challenge":
        await espera(60);
        return responder({ id: "reto", type: "totp" });
      case "POST /auth/v1/factors/f1/verify":
        factores = [totp("f1", "verified")];
        return responder(sesion("aal2"));
      case "GET /auth/v1/user": {
        const respuesta = responder({ id: "u1", factors: factores });
        await espera(20);
        return respuesta;
      }
      case "DELETE /auth/v1/factors/f1":
        factores = [];
        return responder({ id: "f1" });
      default:
        return responder({ id: "f2", type: "totp", totp: { qr_code: SVG, secret: CLAVE, uri: URI } });
    }
  };
  const { mfa } = createClient("http://auth.test", "publica", {
    auth: {
      storageKey: "sf",
      storage: {
        getItem: (llave) => guardado.get(llave) ?? null,
        setItem: (llave, valor) => void guardado.set(llave, valor),
        removeItem: (llave) => void guardado.delete(llave),
      },
      autoRefreshToken: false,
      detectSessionInUrl: false,
      // Como navigator.locks: quien lo suelta se entera un poco después.
      lock: async (_nombre, _tope, tarea) => {
        const resultado = await tarea();
        await espera(0);
        return resultado;
      },
    },
    global: { fetch: servidor },
  }).auth;
  const api: ApiMfa = {
    getAuthenticatorAssuranceLevel: () => mfa.getAuthenticatorAssuranceLevel(),
    listFactors: () => mfa.listFactors(),
    unenroll: (args) => mfa.unenroll(args),
    enroll: (args) => mfa.enroll(args),
    challengeAndVerify: (args) => mfa.challengeAndVerify(args),
  };
  return { api, factores: () => factores.map((f) => `${f.id} ${f.status}`) };
}

test("generar otro QR con una verificacion viva no quita el factor recien verificado", async () => {
  const { api, factores } = clienteReal();
  await cargarEstado(api);
  const resultado = await verificarCodigo(api, "f1", "123456", 10);
  assert.equal(!resultado.ok && resultado.fallo.motivo, "tope");
  const preparacion = await prepararInscripcion(api, AHORA);
  assert.deepEqual(factores(), ["f1 verified"]);
  assert.deepEqual(preparacion, { tipo: "cambio", pantalla: { tipo: "verificada" } });
});

// ---------------------------------------------------------------- quitar

const TODOS = [totp("usado", "verified"), totp("otro", "verified"), totp("colgado", "unverified")];
const quitados = (llamadas: Array<{ metodo: string; args?: unknown }>) =>
  llamadas.filter(({ metodo }) => metodo === "unenroll").map(({ args }) => (args as { factorId: string }).factorId);

test("quita todos los factores y deja para el final el que verifico la sesion", async () => {
  const { api, llamadas } = apiFalsa({ factores: TODOS });
  assert.deepEqual(await quitarFactores(api, "usado"), { ok: true });
  assert.deepEqual(quitados(llamadas), ["otro", "colgado", "usado"]);
});

test("uno que ya no existe no frena nada; cualquier otro fallo para antes del que verifico la sesion", async () => {
  const yaNoEsta = apiFalsa({ factores: TODOS, errorQuitar: { otro: errorAuth("mfa_factor_not_found", 404) } });
  assert.deepEqual(await quitarFactores(yaNoEsta.api, "usado"), { ok: true });
  const roto = apiFalsa({ factores: TODOS, errorQuitar: { otro: errorAuth("unexpected_failure", 500) } });
  const baja = await quitarFactores(roto.api, "usado");
  assert.equal(!baja.ok && baja.fallo.mensaje, "No pudimos quitar tu segundo factor. Intenta de nuevo.");
  assert.equal(!baja.ok && baja.fallo.reportar, true);
  assert.deepEqual(quitados(roto.llamadas), ["otro"]);
});

test("sin la lista de factores, o si se cuelga, no se quita nada", async () => {
  for (const config of [{ errorFactores: errorAuth("unexpected_failure", 500) }, { colgar: ["listFactors" as const] }]) {
    const { api, llamadas } = apiFalsa({ factores: TODOS, ...config });
    assert.equal((await quitarFactores(api, "usado", 20)).ok, false);
    assert.deepEqual(quitados(llamadas), []);
  }
});
