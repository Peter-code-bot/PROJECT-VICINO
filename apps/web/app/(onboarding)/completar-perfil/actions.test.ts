import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Actions = typeof import("./actions");
const UID = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const OP = "10000000-0000-4000-8000-000000000001";
const snapshot = { id: UID, username: "alice", nombre: "Alice", bio: null, foto: null, intereses: null,
  onboarding_camino: "explorar", onboarding_paso: "nombre", onboarding_revision: 1, has_seen_onboarding: false,
  es_vendedor: false, seller_type: "casual", categoria_negocio: null, nombre_negocio: null, descripcion_negocio: null, metodos_pago_aceptados: null };
const RESPONSE = { status: "saved", revision: 1, paso: "nombre", camino: "explorar", snapshot };
const CHECKPOINT = { expectedUserId: UID, operationId: OP, expectedRevision: 0, fromStep: "usuario", nextStep: "nombre", camino: "explorar" as const, fields: { username: "alice" } };

async function load(options: { userId?: string | null; data?: unknown; error?: object; destinoTraido?: string } = {}) {
  const calls: Array<{ name: string; args: unknown }> = [];
  const paths: string[] = [];
  const cookieDeletes: string[] = [];
  const cookieSets: Array<{ key: string; value: string; options: Record<string, unknown> }> = [];
  const sentry = sentryEspia();
  const actions = await cargarReal<Actions>("app/(onboarding)/completar-perfil/actions.ts", { stubs: {
    "@/lib/supabase/server": { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: options.userId === null ? null : { id: options.userId ?? UID } } }) },
      rpc: async (name: string, args: unknown) => { calls.push({ name, args }); return { data: options.data ?? RESPONSE, error: options.error ?? null }; },
    }) },
    "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
    "@/lib/revalidate-session": { revalidatePath: async (path: string) => { paths.push(path); } },
    "next/headers": { cookies: async () => ({ get: () => ({ value: options.destinoTraido ?? "/buscar?q=mesa" }), delete: (key: string) => { cookieDeletes.push(key); },
      set: (key: string, value: string, cookie: Record<string, unknown>) => { cookieSets.push({ key, value, options: cookie }); } }) },
    "@sentry/nextjs": sentry,
  } });
  return { actions, calls, paths, cookieDeletes, cookieSets, sentry };
}

test("checkpoint de A enviado con sesión B no escribe aunque las revisiones coincidan", async () => {
  const f = await load({ userId: OTHER });
  assert.ok((await f.actions.guardarCheckpointOnboarding(CHECKPOINT)).error);
  assert.equal(f.calls.length, 0);
  const final = await f.actions.finalizarOnboarding({ expectedUserId: UID, operationId: OP, expectedRevision: 0, decision: "explorar" });
  assert.ok(final.error); assert.equal(f.calls.length, 0);
});
test("dos datos juntos o pantalla inexistente no pasan la validación de entrada", async () => {
  const f = await load();
  assert.ok((await f.actions.guardarCheckpointOnboarding({ ...CHECKPOINT, fields: { username: "alice", nombre: "Alice" } })).error);
  assert.equal(f.calls.length, 0);
  assert.ok((await f.actions.guardarCheckpointOnboarding({ ...CHECKPOINT, fromStep: "inventado" })).error);
  assert.equal(f.calls.length, 0);
});
test("checkpoint confirma snapshot propio, operación inmutable y no invalida rutas", async () => {
  const f = await load();
  const ack = await f.actions.guardarCheckpointOnboarding(CHECKPOINT);
  assert.equal(ack.success, true); assert.equal(ack.data?.revision, 1);
  assert.deepEqual(f.calls, [{ name: "guardar_checkpoint_onboarding_v3", args: { p_operation_id: OP, p_expected_revision: 0,
    p_from_step: "usuario", p_next_step: "nombre", p_camino: "explorar", p_fields: { username: "alice" } } }]);
  assert.deepEqual(f.paths, []);
});

test("elección usa el recibo v3 sin campos y actualiza el layout sólo después de un ACK propio", async () => {
  const choice = { ...CHECKPOINT, nextStep: "usuario", fields: {} };
  const response = { ...RESPONSE, paso: "usuario", snapshot: { ...snapshot, onboarding_paso: "usuario" } };
  const f = await load({ data: response });
  assert.equal((await f.actions.elegirCaminoOnboarding(choice)).success, true);
  assert.deepEqual(f.calls, [{ name: "guardar_checkpoint_onboarding_v3", args: { p_operation_id: OP,
    p_expected_revision: 0, p_from_step: "usuario", p_next_step: "usuario", p_camino: "explorar", p_fields: {} } }]);
  assert.deepEqual(f.paths, ["/completar-perfil"]);
  for (const data of [{ status: "saved" }, { ...response, status: "conflict" }]) {
    const rejected = await load({ data });
    assert.ok((await rejected.actions.elegirCaminoOnboarding(choice)).error);
    assert.deepEqual(rejected.paths, []);
  }
  const other = await load({ userId: OTHER });
  assert.ok((await other.actions.elegirCaminoOnboarding(choice)).error); assert.equal(other.calls.length, 0);
});

test("el selector no guarda campos ni permite un destino ajeno al recorrido elegido", async () => {
  const f = await load();
  assert.ok((await f.actions.elegirCaminoOnboarding({ ...CHECKPOINT, nextStep: "usuario" })).error);
  assert.ok((await f.actions.elegirCaminoOnboarding({ ...CHECKPOINT, nextStep: "categoria", fields: {} })).error);
  assert.equal(f.calls.length, 0); assert.deepEqual(f.paths, []);
});
test("ACK de otro usuario o mal formado y error transporte conservan operationId como incierto", async () => {
  for (const data of [{ ...RESPONSE, snapshot: { ...snapshot, id: OTHER } }, { ...RESPONSE, revision: 5 }, { status: "saved" }]) {
    const f = await load({ data });
    const result = await f.actions.guardarCheckpointOnboarding(CHECKPOINT);
    assert.equal(result.uncertain, true); assert.ok(result.error);
  }
  const f = await load({ error: { message: "Failed to fetch" } });
  assert.equal((await f.actions.finalizarOnboarding({ expectedUserId: UID, operationId: OP, expectedRevision: 0, decision: "explorar" })).uncertain, true);
});
test("conflicto devuelve snapshot canónico y fallo SQL definido no se clasifica como incierto", async () => {
  const f = await load({ data: { ...RESPONSE, status: "conflict" } });
  const result = await f.actions.guardarCheckpointOnboarding(CHECKPOINT);
  assert.equal(result.conflict, true); assert.equal(result.data?.snapshot.id, UID);
  const invalid = await load({ error: { code: "22023", message: "Categoría inválida" } });
  assert.equal((await invalid.actions.guardarCheckpointOnboarding(CHECKPOINT)).uncertain, undefined);
});
test("legacy, checkpoint y final ocultan mensajes SQL internos incluso bajo código de validación", async () => {
  for (const code of ["22023", "23505", "42501", "P0002"]) {
    const internal = "permission denied for function guardar_paso_onboarding_v2_internal; private policy";
    const f = await load({ error: { code, message: internal } });
    const responses = [
      await f.actions.guardarPasoOnboarding({ nombre: "Vecino" }),
      await f.actions.guardarCheckpointOnboarding(CHECKPOINT),
      await f.actions.finalizarOnboarding({ expectedUserId: UID, operationId: OP, expectedRevision: 0, decision: "explorar" }),
    ];
    for (const response of responses) {
      assert.ok(response.error); assert.notEqual(response.error, internal);
      assert.equal(response.error.includes("_internal"), false);
    }
    assert.deepEqual(f.paths, []);
  }
});
test("colisión de username y guard legal conocidos mantienen mensajes públicos útiles", async () => {
  for (const [code, message] of [
    ["23505", "Ese nombre de usuario ya esta en uso."],
    ["22023", "Ese nombre de usuario esta reservado."],
    ["42501", "Confirma los Términos y el Aviso de Privacidad para continuar."],
    ["22023", "Confirma el nombre de tu negocio antes de comenzar a vender."],
  ]) {
    const f = await load({ error: { code, message } });
    assert.equal((await f.actions.guardarCheckpointOnboarding(CHECKPOINT)).error, message);
    assert.equal(f.sentry.captureException.llamadas.length, 0);
  }
});
test("a quien ya terminó, o manda un paso que no existe, se le contesta sin la jerga de la base", async () => {
  const terminado = await load({ error: { code: "22023", message: "El onboarding ya terminó." } });
  for (const { error } of [
    await terminado.actions.guardarCheckpointOnboarding(CHECKPOINT),
    await terminado.actions.guardarPasoOnboarding({ nombre: "Vecino" }),
  ]) assert.equal(error, "Ya terminaste de completar tu perfil.");
  assert.equal(terminado.sentry.captureException.llamadas.length, 0, "es una respuesta, no un fallo");

  const f = await load();
  const inventado = await f.actions.guardarPasoOnboarding({ paso: "inventado" as never });
  assert.equal(inventado.error, "Ese paso no existe. Vuelve a intentarlo.");
  assert.equal(f.calls.length, 0);
});
test("final preserva retorno seguro durante RSC y sólo invalida una vez al final", async () => {
  const finalSnapshot = { ...snapshot, has_seen_onboarding: true, onboarding_paso: null };
  const f = await load({ data: { ...RESPONSE, paso: null, snapshot: finalSnapshot } });
  const result = await f.actions.finalizarOnboarding({ expectedUserId: UID, operationId: OP, expectedRevision: 0, decision: "explorar" });
  assert.equal(result.success, true); assert.equal(result.destino, "/buscar?q=mesa");
  assert.deepEqual(f.cookieDeletes, []); assert.deepEqual(f.paths, ["/"]);
});

/** Termina el alta con lo que quedó guardado y el destino que se traía. */
async function terminar(guardado: Partial<typeof snapshot>, destinoTraido: string) {
  const final = { ...snapshot, ...guardado, has_seen_onboarding: true, onboarding_paso: null };
  const f = await load({ destinoTraido, data: { ...RESPONSE, paso: null, camino: final.onboarding_camino, snapshot: final } });
  const { destino } = await f.actions.finalizarOnboarding({ expectedUserId: UID, operationId: OP, expectedRevision: 0,
    decision: final.es_vendedor ? "activar" : "explorar" });
  return { destino, cookieSets: f.cookieSets };
}
/** A dónde manda el cargador del alta a quien ya la terminó, con esa cookie. */
async function cargadorManda(cookie: string | undefined) {
  const { loadOnboardingProfile } = await cargarReal<typeof import("./load-profile")>("app/(onboarding)/completar-perfil/load-profile.tsx", { stubs: {
    "@/lib/supabase/server": { createClient: async () => crearSupabaseFalso({ usuario: { id: UID },
      rpc: { mi_perfil: () => ({ status: 200, body: [{ ...snapshot, has_seen_onboarding: true }] }) } }).cliente },
    "next/headers": { cookies: async () => ({ get: () => cookie === undefined ? undefined : { value: cookie } }) },
    "next/navigation": { redirect: (destino: string) => { throw new Error(`redirige a ${destino}`); } },
    "@/components/onboarding/onboarding-shell": { OnboardingShell: () => null },
    "@sentry/nextjs": sentryEspia(),
  } });
  return loadOnboardingProfile().then(() => "se queda", (error: Error) => error.message);
}
const VENDE = { onboarding_camino: "vender", es_vendedor: true };

test("quien termina para vender y no traía otro destino llega a Vender con su bienvenida", async () => {
  // Inicio no es otro destino, tampoco con lo que le cuelga el enlace de una campaña.
  for (const traido of ["/", "/?camp=volante-de-prueba", "/?utm_source=volante", "/vender"]) {
    const { destino, cookieSets } = await terminar(VENDE, traido);
    assert.equal(destino, "/vender?bienvenida=1", traido);
    // El cargador del alta corre en la misma respuesta: si leyera otro destino, ganaría su redirección.
    assert.deepEqual(cookieSets.map(({ key, value }) => [key, value]), [["vicino_onboarding_next", destino]]);
    assert.equal(await cargadorManda(cookieSets[0]!.value), `redirige a ${destino}`);
    // Dura solo esa respuesta: después, volver atrás al alta lleva a Inicio y no otra vez a Vender.
    assert.ok(Number(cookieSets[0]!.options.maxAge) <= 10, "la cookie dura de más");
    assert.equal(await cargadorManda(undefined), "redirige a /");
  }
});
test("el destino que ya traía gana, aunque haya elegido vender", async () => {
  // «Inicia sesión para fundar una comunidad» trae a la pestaña de Comunidades de Inicio.
  for (const traido of ["/comida/pan-de-prueba?ref=enlace", "/vender?from=/perfil", "/?feed=comunidades&tab=descubrir", "/?cats=comida"]) {
    assert.deepEqual(await terminar(VENDE, traido), { destino: traido, cookieSets: [] });
  }
});
test("quien no activó la venta, o eligió explorar, termina en Inicio", async () => {
  // A Vender no podría entrar: el proxy lo mandaría a activar lo que acaba de omitir.
  assert.deepEqual(await terminar({ ...VENDE, es_vendedor: false }, "/"), { destino: "/", cookieSets: [] });
  assert.deepEqual(await terminar({ onboarding_camino: "explorar", es_vendedor: true }, "/"), { destino: "/", cookieSets: [] });
});
