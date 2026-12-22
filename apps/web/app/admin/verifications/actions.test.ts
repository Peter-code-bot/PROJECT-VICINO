/**
 * El rastro de un veredicto lo deja la base: approve_verification_atomic y
 * reject_verification_atomic escriben su fila de audit_log en la misma
 * transaccion que el veredicto. La app no escribe otra por su cuenta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Verificaciones = typeof import("./actions");

const ADMIN = "00000000-0000-4000-8000-000000000001";
const VENDEDOR = "00000000-0000-4000-8000-000000000002";
const VERIFICACION = "00000000-0000-4000-8000-000000000003";

async function cargarVeredictos() {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: ADMIN },
    tablas: { user_roles: [{ role: "admin" }], seller_verification: [{ user_id: VENDEDOR }] },
    rpc: {
      approve_verification_atomic: () => ({ status: 200, body: null }),
      reject_verification_atomic: () => ({ status: 200, body: null }),
      notify_user_as_staff: () => ({ status: 200, body: null }),
    },
  });
  const sentry = sentryEspia();
  const mod = await cargarReal<Verificaciones>("app/admin/verifications/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
    },
  });
  const escrituras = () =>
    peticiones.filter(({ metodo }) => metodo !== "GET").map(({ recurso, cuerpo }) => ({ recurso, cuerpo }));
  return { mod, escrituras, sentry };
}

test("aprobar: el veredicto y el aviso, sin una segunda fila en la bitacora", async () => {
  const { mod, escrituras, sentry } = await cargarVeredictos();
  assert.deepEqual(await mod.approveVerification(VERIFICACION, VENDEDOR), { success: true });

  const [veredicto, aviso, ...resto] = escrituras();
  assert.deepEqual(veredicto, {
    recurso: "rpc/approve_verification_atomic",
    cuerpo: { p_verification_id: VERIFICACION, p_user_id: VENDEDOR },
  });
  assert.equal(aviso?.recurso, "rpc/notify_user_as_staff");
  assert.deepEqual(resto, []);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("rechazar: la nota limpia, el aviso a quien vende y ninguna fila de mas", async () => {
  const { mod, escrituras, sentry } = await cargarVeredictos();
  assert.deepEqual(await mod.rejectVerification(VERIFICACION, "  La foto sale borrosa  "), { success: true });

  const [veredicto, aviso, ...resto] = escrituras();
  assert.deepEqual(veredicto, {
    recurso: "rpc/reject_verification_atomic",
    cuerpo: { p_verification_id: VERIFICACION, p_note: "La foto sale borrosa" },
  });
  assert.equal(aviso?.recurso, "rpc/notify_user_as_staff");
  assert.equal((aviso?.cuerpo as { p_user_id?: string }).p_user_id, VENDEDOR);
  assert.deepEqual(resto, []);
  assert.equal(sentry.captureException.llamadas.length, 0);
});
