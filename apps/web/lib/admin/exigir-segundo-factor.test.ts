/**
 * Segundo factor en las acciones del panel: solo pasa una sesion aal2 y, ante
 * cualquier duda, se rechaza. Que cada accion lo pida lo prueban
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
import { cargarReal, WEB } from "../pruebas/cargar-real";

type Modulo = typeof import("./exigir-segundo-factor");
type Cliente = Parameters<Modulo["exigirSegundoFactor"]>[0];

const cargar = () => cargarReal<Modulo>("lib/admin/exigir-segundo-factor.ts");

/** Un cliente de Supabase que solo sabe decir el nivel de su sesion. */
const conNivel = (responder: () => unknown): Cliente =>
  ({ auth: { mfa: { getAuthenticatorAssuranceLevel: async () => responder() } } }) as unknown as Cliente;

test("una sesion con segundo factor pasa", async () => {
  const { exigirSegundoFactor, sesionConSegundoFactor } = await cargar();
  const cliente = conNivel(() => ({ data: { currentLevel: "aal2" }, error: null }));
  assert.equal(await sesionConSegundoFactor(cliente), true);
  assert.deepEqual(await exigirSegundoFactor(cliente), { ok: true });
});

test("sin segundo factor verificado, o sin poder saberlo, no pasa", async () => {
  const { exigirSegundoFactor, sesionConSegundoFactor, MENSAJE_SEGUNDO_FACTOR } = await cargar();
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
    const cliente = conNivel(responder);
    assert.equal(await sesionConSegundoFactor(cliente), false, nombre);
    assert.deepEqual(await exigirSegundoFactor(cliente), { ok: false, error: MENSAJE_SEGUNDO_FACTOR }, nombre);
  }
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
