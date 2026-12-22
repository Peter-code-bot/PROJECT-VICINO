/**
 * Segundo factor en las acciones del panel. Con el interruptor de la base
 * prendido solo pasa una sesion aal2; apagado, todo sigue como siempre; y si no
 * se puede saber como esta, se rechaza. Que cada accion lo pida lo prueban
 * app/admin/moderation/actions.test.ts, app/admin/disputes/actions.test.ts y
 * scripts/test-admin-role-security.ts; que la base tambien lo pida,
 * scripts/test-segundo-factor-acciones-sql.ts.
 *
 *   cd apps/web && node --import tsx --test lib/admin/exigir-segundo-factor.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cargarReal, sentryEspia, WEB } from "../pruebas/cargar-real";

type Modulo = typeof import("./exigir-segundo-factor");
type Cliente = Parameters<Modulo["exigirSegundoFactor"]>[0];

async function cargar() {
  const sentry = sentryEspia();
  const modulo = await cargarReal<Modulo>("lib/admin/exigir-segundo-factor.ts", { stubs: { "@sentry/nextjs": sentry } });
  return { ...modulo, sentry };
}

const PRENDIDO = () => ({ data: true, error: null });
const APAGADO = () => ({ data: false, error: null });
const AAL1 = () => ({ data: { currentLevel: "aal1" }, error: null });
const AAL2 = () => ({ data: { currentLevel: "aal2" }, error: null });

/** Un cliente de Supabase que solo sabe el nivel de su sesion y como esta el interruptor. */
function clienteCon(nivel: () => unknown, interruptor: () => unknown = PRENDIDO) {
  const leidas: string[] = [];
  const cliente = {
    auth: { mfa: { getAuthenticatorAssuranceLevel: async () => nivel() } },
    rpc: async (funcion: string) => {
      leidas.push(funcion);
      return interruptor();
    },
  } as unknown as Cliente;
  return { cliente, leidas };
}

test("una sesion con segundo factor pasa, sin mirar el interruptor", async () => {
  const { exigirSegundoFactor, faltaSegundoFactor } = await cargar();
  const { cliente, leidas } = clienteCon(AAL2);
  assert.deepEqual(await exigirSegundoFactor(cliente), { ok: true });
  assert.equal(await faltaSegundoFactor(cliente), false);
  assert.deepEqual(leidas, []);
});

test("prendido: sin segundo factor verificado, o sin poder saberlo, no pasa", async () => {
  const { exigirSegundoFactor, faltaSegundoFactor, MENSAJE_SEGUNDO_FACTOR } = await cargar();
  const casos: Array<[string, () => unknown]> = [
    ["aal1", () => ({ data: { currentLevel: "aal1" }, error: null })],
    // nextLevel es lo que la cuenta PODRIA alcanzar, no lo que la sesion tiene.
    ["aal1 con un factor sin usar", () => ({ data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null })],
    ["sin sesion", () => ({ data: { currentLevel: null, nextLevel: null }, error: null })],
    ["un error, aunque traiga aal2", () => ({ data: { currentLevel: "aal2" }, error: new Error("fallo") })],
    ["sin datos", () => ({ data: null, error: null })],
    ["una respuesta vacia", () => undefined],
    [
      "una excepcion",
      () => {
        throw new Error("JWT ilegible");
      },
    ],
  ];
  for (const [nombre, responder] of casos) {
    const { cliente } = clienteCon(responder);
    assert.deepEqual(await exigirSegundoFactor(cliente), { ok: false, error: MENSAJE_SEGUNDO_FACTOR }, nombre);
    assert.equal(await faltaSegundoFactor(cliente), true, nombre);
  }
});

test("apagado, o sin la migracion, una sesion normal pasa y no se avisa de nada", async () => {
  const { exigirSegundoFactor, faltaSegundoFactor, sentry } = await cargar();
  const casos: Array<[string, () => unknown]> = [
    ["apagado", APAGADO],
    ["PostgREST no conoce la funcion", () => ({ data: null, error: { code: "PGRST202" } })],
    ["PostgREST la recuerda pero la base ya no la tiene", () => ({ data: null, error: { code: "42883" } })],
  ];
  for (const [nombre, interruptor] of casos) {
    const { cliente, leidas } = clienteCon(AAL1, interruptor);
    assert.deepEqual(await exigirSegundoFactor(cliente), { ok: true }, nombre);
    assert.equal(await faltaSegundoFactor(cliente), false, nombre);
    assert.deepEqual(leidas, ["segundo_factor_exigido", "segundo_factor_exigido"], nombre);
  }
  assert.equal(sentry.captureMessage.llamadas.length, 0);
});

test("si no se puede saber como esta el interruptor, no pasa, dice que se reintente y queda reportado", async () => {
  const { exigirSegundoFactor, faltaSegundoFactor, MENSAJE_SEGUNDO_FACTOR, sentry } = await cargar();
  const casos: Array<[string, () => unknown]> = [
    ["la base contesta con otro error", () => ({ data: null, error: { code: "42501" } })],
    ["un error sin codigo", () => ({ data: null, error: {} })],
    ["ni si ni no", () => ({ data: null, error: null })],
    ["una respuesta vacia", () => undefined],
    [
      "sin red",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ];
  for (const [nombre, interruptor] of casos) {
    const { cliente } = clienteCon(AAL1, interruptor);
    const resultado = await exigirSegundoFactor(cliente);
    assert.equal(resultado.ok, false, nombre);
    assert.ok(!resultado.ok && /Inténtalo de nuevo/.test(resultado.error), nombre);
    assert.ok(!resultado.ok && resultado.error !== MENSAJE_SEGUNDO_FACTOR, nombre);
    // La pagina no afirma que falte algo que no sabe si se pide.
    assert.equal(await faltaSegundoFactor(cliente), false, nombre);
  }
  assert.equal(sentry.captureMessage.llamadas.length, casos.length * 2);
});

test("reconoce el rechazo de la base por su HINT, el mismo que escribe la migracion", async () => {
  const { avisoDeSegundoFactor, MENSAJE_SEGUNDO_FACTOR } = await cargar();
  const migracion = readFileSync(
    path.join(WEB, "../../supabase/migrations/20261223100000_segundo_factor_acciones_admin.sql"),
    "utf8",
  );
  const pistas = [...migracion.matchAll(/HINT = '([^']+)'/g)].map((m) => m[1]);
  assert.equal(pistas.length, 2, "la guardia y resolve_dispute_admin");
  for (const hint of pistas) assert.equal(avisoDeSegundoFactor({ hint }), MENSAJE_SEGUNDO_FACTOR);

  for (const error of [{ hint: "otra pista" }, { hint: null }, {}, null, undefined]) {
    assert.equal(avisoDeSegundoFactor(error), null);
  }
});
