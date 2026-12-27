import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { conTextosLegales, estadoLegal } from "../../lib/pruebas/textos-legales";

type Legal = typeof import("./legal");
const UID = "00000000-0000-4000-8000-000000000001";
/** La web trae dos versiones de los Términos: la que vale y la que viene. */
const TERMINOS_VERSION = "7.1", TERMINOS_PROXIMOS = "7.2", AVISO_VERSION = "8.4";
const INPUT = { expectedUserId: UID, terminosVersion: TERMINOS_VERSION, avisoVersion: AVISO_VERSION, aceptaTerminos: true, acusaAviso: true };
const STATE = estadoLegal(TERMINOS_VERSION, AVISO_VERSION);

async function load(options: { user?: { id: string } | null; error?: object; data?: unknown } = {}) {
  const calls: Array<{ name: string; args: unknown }> = [];
  const sentry = sentryEspia();
  const revalidatePath = espia<[string]>();
  const cliente = {
    auth: { getUser: async () => ({ data: { user: options.user === undefined ? { id: UID } : options.user } }) },
    rpc: async (name: string, args: unknown) => { calls.push({ name, args }); return { data: options.data ?? STATE, error: options.error ?? null }; },
  };
  const legal = await cargarReal<Legal>("app/actions/legal.ts", { stubs: {
    "@/lib/supabase/server": { createClient: async () => cliente },
    "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
    "@/lib/revalidate-session": { revalidatePath },
    "@sentry/nextjs": sentry,
    ...conTextosLegales({ terminos: [TERMINOS_VERSION, TERMINOS_PROXIMOS], aviso: [AVISO_VERSION] }),
  } });
  return { legal, calls, sentry, revalidatePath };
}

test("compatibilidad: el registro invisible anterior ya no escribe nada", async () => {
  const f = await load();
  assert.deepEqual(await f.legal.registrarAceptacionLegal(), { success: true, registradas: 0 });
  assert.equal(f.calls.length, 0);
});
test("confirmación no autenticada o cuenta cambiada no alcanza RPC", async () => {
  const anonymous = await load({ user: null });
  assert.ok((await anonymous.legal.confirmarDocumentosCuenta(INPUT)).error);
  assert.equal(anonymous.calls.length, 0);
  const changed = await load({ user: { id: "00000000-0000-4000-8000-000000000002" } });
  assert.ok((await changed.legal.confirmarDocumentosCuenta(INPUT)).error);
  assert.equal(changed.calls.length, 0);
});
test("casillas falsas, versión antigua y metadata adicional no se aceptan", async () => {
  const f = await load();
  for (const input of [{ ...INPUT, aceptaTerminos: false }, { ...INPUT, acusaAviso: false }, { ...INPUT, terminosVersion: "0.0" }, { ...INPUT, aceptado_en: "2020-01-01" }])
    assert.ok((await f.legal.confirmarDocumentosCuenta(input)).error);
  assert.equal(f.calls.length, 0);
});
test("acción expresa manda versiones visibles y dos decisiones, nunca fecha/modo del cliente", async () => {
  const f = await load();
  assert.deepEqual(await f.legal.confirmarDocumentosCuenta(INPUT), { success: true });
  assert.deepEqual(f.calls, [{ name: "confirmar_documentos_cuenta", args: {
    p_terminos_version: TERMINOS_VERSION, p_aviso_version: AVISO_VERSION, p_acepta_terminos: true, p_acusa_aviso: true,
  } }]);
});
test("el día del cambio se acepta la versión nueva; una que esta web no enseña, nunca", async () => {
  const f = await load({ data: estadoLegal(TERMINOS_PROXIMOS, AVISO_VERSION) });
  assert.deepEqual(await f.legal.confirmarDocumentosCuenta({ ...INPUT, terminosVersion: TERMINOS_PROXIMOS }), { success: true });
  assert.equal((f.calls[0]?.args as { p_terminos_version: string }).p_terminos_version, TERMINOS_PROXIMOS);
  for (const input of [{ ...INPUT, terminosVersion: "7.3" }, { ...INPUT, avisoVersion: "8.5" }, { ...INPUT, terminosVersion: AVISO_VERSION }])
    assert.ok((await f.legal.confirmarDocumentosCuenta(input)).error);
  assert.equal(f.calls.length, 1);
});
test("si entre medias empezó a valer un texto que esta web no tiene, no se dice que quedó confirmado", async () => {
  // La puerta deja pasar ese estado; la acción no puede leerlo como un sí.
  const f = await load({ data: estadoLegal(TERMINOS_VERSION, "8.5", ["aviso"]) });
  assert.ok((await f.legal.confirmarDocumentosCuenta(INPUT)).error);
  assert.deepEqual(f.revalidatePath.llamadas, []);
});
test("al confirmar se olvida el desvío que el navegador guardó; si no se confirmó, no", async () => {
  // Quien llegó desviado desde el inicio de sesión tiene guardado que su destino
  // lleva a esta pantalla: sin esto, aceptar lo deja en blanco, saltando entre las dos.
  const f = await load();
  await f.legal.confirmarDocumentosCuenta(INPUT);
  assert.deepEqual(f.revalidatePath.llamadas, [["/confirmar-cuenta"]]);
  const fallida = await load({ error: { code: "P0002", message: "sin perfil" } });
  await fallida.legal.confirmarDocumentosCuenta(INPUT);
  assert.deepEqual(fallida.revalidatePath.llamadas, []);
});
test("cambio de versión durante la petición devuelve error y no anuncia confirmación", async () => {
  const message = "Los documentos cambiaron. Recarga y revisa las versiones actuales.";
  const f = await load({ error: { code: "22023", message } });
  assert.equal((await f.legal.confirmarDocumentosCuenta(INPUT)).error, message);
  assert.equal(f.sentry.captureException.llamadas.length, 0);
});
test("códigos SQL conocidos con detalles internos no se devuelven al confirmar", async () => {
  for (const code of ["22023", "42501", "P0002", "23505"]) {
    const internal = "permission denied for function internal_legal_rpc; private row and policy";
    const f = await load({ error: { code, message: internal } });
    const result = await f.legal.confirmarDocumentosCuenta(INPUT);
    assert.ok(result.error); assert.equal(result.error.includes("internal_legal_rpc"), false);
    assert.notEqual(result.error, internal); assert.equal(f.calls.length, 1);
  }
});
test("respuesta incierta o sin confirmación exige reintentar", async () => {
  const malformed = await load({ data: { confirmed: true } });
  assert.ok((await malformed.legal.confirmarDocumentosCuenta(INPUT)).error);
  const unconfirmed = await load({ data: { ...STATE, confirmed: false } });
  assert.ok((await unconfirmed.legal.confirmarDocumentosCuenta(INPUT)).error);
});
