/**
 * Borrar la cuenta pide haberse identificado hace poco.
 *
 * La regla vive dos veces: en la Edge Function, que es la que manda, y en la
 * web, que la adelanta para pedir la identificacion antes de llamar. Aqui se
 * pasa la misma tabla por las dos: si una cambia sola, esto falla.
 *
 *   pnpm exec tsx --test scripts/test-delete-account-identidad.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as funcion from "../supabase/functions/delete-account/identidad";
import * as web from "../apps/web/lib/auth/identidad-reciente";

const AHORA = Date.UTC(2026, 11, 21, 12, 0, 0);
const hace = (segundos: number): number => AHORA / 1000 - segundos;
const MINUTO = 60;

const base64url = (texto: string): string => Buffer.from(texto, "utf8").toString("base64url");
/** Un token como los de Auth. La firma no se mira aqui: la comprueba getUser() antes. */
const tokenCon = (claims: unknown): string => `${base64url('{"alg":"HS256"}')}.${base64url(JSON.stringify(claims))}.firma`;
const conAmr = (...amr: unknown[]): string => tokenCon({ sub: "00000000-0000-4000-8000-000000000001", nombre: "Iñaki ñandú", amr });

const CASOS: [string, string, boolean][] = [
  ["contraseña de hace un minuto", conAmr({ method: "password", timestamp: hace(MINUTO) }), true],
  ["código o enlace de correo", conAmr({ method: "otp", timestamp: hace(MINUTO) }), true],
  ["enlace mágico", conAmr({ method: "magiclink", timestamp: hace(MINUTO) }), true],
  ["Google o Apple", conAmr({ method: "oauth", timestamp: hace(MINUTO) }), true],
  ["recuperación de contraseña", conAmr({ method: "recovery", timestamp: hace(MINUTO) }), true],
  ["registro recién hecho", conAmr({ method: "email/signup", timestamp: hace(MINUTO) }), true],
  ["justo a los diez minutos", conAmr({ method: "password", timestamp: hace(10 * MINUTO) }), true],
  ["un segundo después de los diez minutos", conAmr({ method: "password", timestamp: hace(10 * MINUTO + 1) }), false],
  ["sesión de hace un mes", conAmr({ method: "oauth", timestamp: hace(30 * 24 * 60 * MINUTO) }), false],
  ["cuenta la más reciente, venga en el orden que venga",
    conAmr({ method: "oauth", timestamp: hace(30 * 24 * 60 * MINUTO) }, { method: "password", timestamp: hace(MINUTO) }), true],
  // Con la sesion de otra persona se puede dar de alta un segundo factor: no prueba quien es.
  ["segundo factor recién puesto en una sesión vieja",
    conAmr({ method: "totp", timestamp: hace(1) }, { method: "password", timestamp: hace(60 * MINUTO) }), false],
  ["segundo factor por teléfono", conAmr({ method: "mfa/phone", timestamp: hace(1) }), false],
  ["refrescar la sesión no es identificarse", conAmr({ method: "token_refresh", timestamp: hace(1) }), false],
  ["sesión anónima", conAmr({ method: "anonymous", timestamp: hace(1) }), false],
  ["método que no se conoce", conAmr({ method: "algo_nuevo", timestamp: hace(1) }), false],
  ["reloj un poco adelantado", conAmr({ method: "password", timestamp: hace(-30) }), true],
  ["hora imposible, muy en el futuro", conAmr({ method: "password", timestamp: hace(-3600) }), false],
  ["una hora imposible no tapa una buena",
    conAmr({ method: "password", timestamp: hace(-3600) }, { method: "oauth", timestamp: hace(MINUTO) }), true],
  ["hora que no es número", conAmr({ method: "password", timestamp: String(hace(MINUTO)) }), false],
  ["hora en NaN", tokenCon({ amr: [{ method: "password", timestamp: null }] }), false],
  ["amr como lista de textos", conAmr("password", "otp"), false],
  ["amr vacío", conAmr(), false],
  ["sin amr", tokenCon({ sub: "x" }), false],
  ["amr que no es lista", tokenCon({ amr: { method: "password", timestamp: hace(1) } }), false],
  ["contenido que no es un objeto", tokenCon("password"), false],
  ["contenido null", tokenCon(null), false],
  ["token sin tres partes", "a.b", false],
  ["token que no es base64", "a.%%%.c", false],
  ["token vacío", "", false],
];

for (const [nombre, token, esperado] of CASOS) {
  test(`identificación reciente · ${nombre}: ${esperado ? "sí" : "no"}`, () => {
    assert.equal(funcion.identidadReciente(token, AHORA), esperado, "Edge Function");
    assert.equal(web.identidadReciente(token, AHORA), esperado, "web");
  });
}

test("las dos copias usan el mismo plazo", () => {
  assert.equal(funcion.VIGENCIA_IDENTIDAD_S, 600);
  assert.equal(web.VIGENCIA_IDENTIDAD_S, funcion.VIGENCIA_IDENTIDAD_S);
});

test("cambiar la contraseña pide venir del correo de recuperación, de hace media hora o menos", () => {
  const casos: [string, unknown[], boolean][] = [
    ["recién llegado del enlace", [{ method: "recovery", timestamp: hace(MINUTO) }], true],
    ["código de correo", [{ method: "otp", timestamp: hace(MINUTO) }], true],
    ["a los treinta minutos", [{ method: "recovery", timestamp: hace(30 * MINUTO) }], true],
    ["pasados los treinta minutos", [{ method: "recovery", timestamp: hace(30 * MINUTO + 1) }], false],
    ["sesión normal con contraseña", [{ method: "password", timestamp: hace(1) }], false],
    ["sesión de Google", [{ method: "oauth", timestamp: hace(1) }], false],
    ["recuperación vieja y contraseña nueva",
      [{ method: "password", timestamp: hace(1) }, { method: "recovery", timestamp: hace(24 * 60 * MINUTO) }], false],
  ];
  for (const [nombre, amr, esperado] of casos) {
    assert.equal(web.recuperacionReciente(conAmr(...amr), AHORA), esperado, nombre);
  }
});

test("qué se le ofrece a cada cuenta para identificarse", () => {
  const de = (email: string | undefined, app_metadata: Record<string, unknown>) => web.metodosDeIdentidad({ email, app_metadata });
  assert.deepEqual(de("a@example.invalid", { provider: "email", providers: ["email"] }),
    { contrasena: true, proveedores: [], correo: "a@example.invalid", correoOculto: false });
  assert.deepEqual(de("a@example.invalid", { provider: "google", providers: ["google"] }),
    { contrasena: false, proveedores: ["google"], correo: "a@example.invalid", correoOculto: false });
  assert.deepEqual(de("a@example.invalid", { provider: "email", providers: ["email", "google", "apple"] }),
    { contrasena: true, proveedores: ["google", "apple"], correo: "a@example.invalid", correoOculto: false });
  // Correo oculto de Apple: el mensaje puede no llegar, asi que se avisa.
  assert.deepEqual(de("x1@PrivateRelay.AppleID.com", { provider: "apple", providers: ["apple"] }),
    { contrasena: false, proveedores: ["apple"], correo: "x1@PrivateRelay.AppleID.com", correoOculto: true });
  // Cuentas sin proveedor conocido: tienen contrasena y ninguna identidad enlazada.
  assert.deepEqual(de("a@example.invalid", {}),
    { contrasena: true, proveedores: [], correo: "a@example.invalid", correoOculto: false });
  assert.deepEqual(de(undefined, { providers: "google" }),
    { contrasena: true, proveedores: [], correo: null, correoOculto: false });
  assert.deepEqual(de("a@example.invalid", { provider: "google" }),
    { contrasena: false, proveedores: ["google"], correo: "a@example.invalid", correoOculto: false });
});
