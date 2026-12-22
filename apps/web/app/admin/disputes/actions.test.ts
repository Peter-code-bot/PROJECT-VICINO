/**
 * Resolver una disputa pide ser admin y tener el segundo factor en la sesion.
 * Que la base pida lo mismo si se llama directo a resolve_dispute_admin lo
 * prueba scripts/test-segundo-factor-acciones-sql.ts.
 *
 *   cd apps/web && node --import tsx --test app/admin/disputes/actions.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./actions");

const DISPUTA = "00000000-0000-4000-8000-000000000033";
const DATOS = { disputeId: DISPUTA, decision: "resolved_buyer", nota: "Entregó otra cosa distinta." };
const PIDE_SEGUNDO_FACTOR = /^Esta acción pide tu segundo factor\./;

interface Opciones {
  invitado?: boolean;
  sinRol?: boolean;
  /** Nivel de la sesion; con segundo factor si no se dice otra cosa. */
  aal?: string;
  respuesta?: RespuestaFalsa;
}

async function cargar({ invitado, sinRol, aal = "aal2", respuesta = { status: 200, body: null } }: Opciones = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: invitado ? null : { id: "00000000-0000-4000-8000-000000000001" },
    tablas: { user_roles: sinRol ? [] : [{ role: "admin" }] },
    rpc: { resolve_dispute_admin: () => respuesta },
  });
  const mfa = { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: aal }, error: null }) };
  const cuotas: string[] = [];
  const sentry = sentryEspia();
  const { resolveDispute } = await cargarReal<Acciones>("app/admin/disputes/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/supabase/server": { createClient: async () => ({ ...cliente, auth: { ...cliente.auth, mfa } }) },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        enforce: async (_limitador: unknown, id: string) => {
          cuotas.push(id);
          return { ok: true };
        },
      },
    },
  });
  return { resolveDispute, cuotas, sentry, rpc: () => peticiones.filter((p) => p.recurso.startsWith("rpc/")) };
}

test("un admin con segundo factor resuelve la disputa", async () => {
  const { resolveDispute, rpc } = await cargar();
  assert.deepEqual(await resolveDispute(DATOS), { success: true });
  assert.deepEqual(
    rpc().map((p) => p.cuerpo),
    [{ p_dispute_id: DISPUTA, p_decision: "resolved_buyer", p_nota: DATOS.nota }],
  );
});

test("un admin sin segundo factor no la resuelve ni gasta cuota", async () => {
  const { resolveDispute, rpc, cuotas } = await cargar({ aal: "aal1" });
  for (const decision of ["resolved_buyer", "resolved_seller", "closed"]) {
    assert.match((await resolveDispute({ ...DATOS, decision })).error ?? "", PIDE_SEGUNDO_FACTOR, decision);
  }
  assert.equal(rpc().length, 0);
  assert.deepEqual(cuotas, []);
});

test("sin sesion o sin rol la respuesta es la de siempre, aunque haya segundo factor", async () => {
  for (const caso of [{ invitado: true }, { sinRol: true }]) {
    const { resolveDispute, rpc } = await cargar(caso);
    assert.deepEqual(await resolveDispute(DATOS), { error: "No autorizado" });
    assert.equal(rpc().length, 0);
  }
});

test("si es la base la que pide el segundo factor, se explica y no se cuenta como fallo", async () => {
  const { resolveDispute, sentry } = await cargar({
    respuesta: {
      status: 403,
      body: { code: "42501", message: "Esta accion pide el segundo factor.", hint: "segundo_factor" },
    },
  });
  assert.match((await resolveDispute(DATOS)).error ?? "", PIDE_SEGUNDO_FACTOR);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("los demas errores de la base siguen igual y van a Sentry", async () => {
  for (const [message, esperado] of [
    ["dispute not found or already resolved", "Dispute no encontrada o ya resuelta"],
    ["forbidden: admin role required", "No autorizado"],
    ["detalle interno", "No se pudo resolver la disputa. Intenta de nuevo."],
  ]) {
    const { resolveDispute, sentry } = await cargar({ respuesta: { status: 400, body: { code: "P0001", message } } });
    assert.deepEqual(await resolveDispute(DATOS), { error: esperado });
    assert.equal(sentry.captureException.llamadas.length, 1, message);
  }
});
