/**
 * El veredicto lleva lo que el panel enseno: las fotos, el tipo de documento y la
 * universidad. La base lo compara, decide y deja el rastro en audit_log, todo en la
 * misma transaccion: si no cuadra no cambia nada, y la app lo dice sin avisar a quien
 * vende ni escribir otra fila por su cuenta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { pideActualizar } from "../../../lib/avisar-error";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type OpcionesSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Verificaciones = typeof import("./actions");

const ADMIN = "00000000-0000-4000-8000-000000000001";
const VENDEDOR = "00000000-0000-4000-8000-000000000002";
const VERIFICACION = "00000000-0000-4000-8000-000000000003";
const foto = (nombre: string) => ({ ruta: `${VENDEDOR}/${nombre}-1`, version: "2026-12-23T18:00:00.123Z" });
const FOTOS = {
  selfie: foto("selfie"), frente: foto("ine_front"), reverso: foto("ine_back"),
  tipo: "Credencial Universitaria", universidad: "BUAP" as string | null,
};

const bien = () => ({ status: 200, body: null });
const DECIDEN = ["aprobar_verificacion_con_fotos", "rechazar_verificacion_con_fotos"];

async function cargarVeredictos({
  veredicto = bien,
  esAdmin = true,
}: { veredicto?: (() => RespuestaFalsa) | null; esAdmin?: boolean } = {}) {
  const rpc: NonNullable<OpcionesSupabaseFalso["rpc"]> = {
    approve_verification_atomic: bien,
    reject_verification_atomic: bien,
    notify_user_as_staff: bien,
    ...(veredicto && Object.fromEntries(DECIDEN.map((nombre) => [nombre, veredicto]))),
  };
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: ADMIN },
    tablas: { user_roles: esAdmin ? [{ role: "admin" }] : [], seller_verification: [{ user_id: VENDEDOR }] },
    rpc,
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

/** Las dos decisiones, con la RPC que le toca a cada una. */
const DECISIONES = [
  {
    nombre: "aprobar",
    rpc: "rpc/aprobar_verificacion_con_fotos",
    decidir: (mod: Verificaciones, fotos: unknown) =>
      mod.approveVerification(VERIFICACION, VENDEDOR, fotos as typeof FOTOS),
  },
  {
    nombre: "rechazar",
    rpc: "rpc/rechazar_verificacion_con_fotos",
    decidir: (mod: Verificaciones, fotos: unknown) =>
      mod.rejectVerification(VERIFICACION, "La foto sale borrosa", fotos as typeof FOTOS),
  },
];

test("aprobar: el veredicto con sus fotos y el aviso, sin una segunda fila en la bitacora", async () => {
  const { mod, escrituras, sentry } = await cargarVeredictos();
  assert.deepEqual(await mod.approveVerification(VERIFICACION, VENDEDOR, FOTOS), { success: true });

  const [veredicto, aviso, ...resto] = escrituras();
  assert.deepEqual(veredicto, {
    recurso: "rpc/aprobar_verificacion_con_fotos",
    cuerpo: { p_verification_id: VERIFICACION, p_user_id: VENDEDOR, p_fotos: FOTOS },
  });
  assert.equal(aviso?.recurso, "rpc/notify_user_as_staff");
  assert.deepEqual(resto, []);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("rechazar: la nota limpia, las fotos, el aviso a quien vende y ninguna fila de mas", async () => {
  const { mod, escrituras, sentry } = await cargarVeredictos();
  assert.deepEqual(await mod.rejectVerification(VERIFICACION, "  La foto sale borrosa  ", FOTOS), { success: true });

  const [veredicto, aviso, ...resto] = escrituras();
  assert.deepEqual(veredicto, {
    recurso: "rpc/rechazar_verificacion_con_fotos",
    cuerpo: { p_verification_id: VERIFICACION, p_note: "La foto sale borrosa", p_fotos: FOTOS },
  });
  assert.equal(aviso?.recurso, "rpc/notify_user_as_staff");
  assert.equal((aviso?.cuerpo as { p_user_id?: string }).p_user_id, VENDEDOR);
  assert.deepEqual(resto, []);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

for (const { nombre, rpc, decidir } of DECISIONES) {
  for (const [motivo, mensaje] of [
    ["fotos_cambiaron", "Los datos de esta solicitud cambiaron. Recarga la página para ver los nuevos."],
    ["foto_sin_mostrar", "No se pudo comprobar alguna de las fotos. Recarga la página y míralas antes de aprobar."],
    ["ya_decidida", "Esa verificación ya está decidida. Recarga la página."],
    ["un_motivo_nuevo", "Esa verificación cambió. Recarga la página."],
  ] as const) {
    test(`${nombre}: ${motivo} se dice con que recargar, sin avisar a quien vende ni a Sentry`, async () => {
      const { mod, escrituras, sentry } = await cargarVeredictos({
        veredicto: () => ({ status: 409, body: { code: "PT409", details: null, hint: motivo, message: "texto del motor" } }),
      });
      assert.deepEqual(await decidir(mod, FOTOS), { error: mensaje });
      assert.ok(pideActualizar(mensaje), "sale el boton para recargar");
      assert.deepEqual(escrituras().map(({ recurso }) => recurso), [rpc]);
      assert.equal(sentry.captureException.llamadas.length, 0);
    });
  }

  test(`${nombre}: lo que la base no deja se dice igual que siempre`, async () => {
    for (const [status, code, dice, enSentry] of [
      [403, "VC403", /tu propia verificación/, 0],
      [400, "23514", /le faltan documentos/, 1],
      [403, "42501", /no tiene permiso de revisión/, 1],
      [404, "P0002", /ya no está en la cola/, 1],
    ] as const) {
      const { mod, escrituras, sentry } = await cargarVeredictos({
        veredicto: () => ({ status, body: { code, details: null, hint: null, message: "texto del motor" } }),
      });
      assert.match((await decidir(mod, FOTOS)).error ?? "", dice);
      assert.deepEqual(escrituras().map(({ recurso }) => recurso), [rpc], code);
      assert.equal(sentry.captureException.llamadas.length, enSentry, code);
    }
  });

  test(`${nombre}: si la base todavia no tiene la funcion, lo dice y no usa otra`, async () => {
    const { mod, escrituras, sentry } = await cargarVeredictos({ veredicto: null });
    assert.match((await decidir(mod, FOTOS)).error ?? "", /falta una actualización del servidor/);
    assert.deepEqual(escrituras().map(({ recurso }) => recurso), [rpc]);
    assert.equal(sentry.captureException.llamadas.length, 1);
  });

  test(`${nombre}: sin las tres fotos no se le pregunta a la base`, async () => {
    const { mod, escrituras } = await cargarVeredictos();
    for (const fotos of [
      undefined,
      null,
      {},
      { selfie: FOTOS.selfie, frente: FOTOS.frente },
      { ...FOTOS, reverso: "ruta" },
      { ...FOTOS, reverso: { ruta: FOTOS.reverso.ruta } },
      { ...FOTOS, reverso: { ruta: FOTOS.reverso.ruta, version: "ayer" } },
    ]) {
      assert.deepEqual(await decidir(mod, fotos), { error: "Faltan las fotos de la solicitud. Recarga la página." }, JSON.stringify(fotos));
    }
    assert.deepEqual(escrituras(), []);
  });

  test(`${nombre}: sin el tipo de documento o la universidad que se ensenaron, tampoco`, async () => {
    const { mod, escrituras } = await cargarVeredictos();
    const error = "Faltan datos de la solicitud. Recarga la página.";
    assert.ok(pideActualizar(error), "sale el boton para recargar");
    for (const cambio of [{ tipo: undefined }, { universidad: undefined }, { tipo: 1 }, { universidad: {} }]) {
      assert.deepEqual(await decidir(mod, { ...FOTOS, ...cambio }), { error }, JSON.stringify(cambio));
    }
    assert.deepEqual(escrituras(), []);
  });

  test(`${nombre}: una solicitud sin tipo o sin universidad viaja asi, y decide la base`, async () => {
    const { mod, escrituras } = await cargarVeredictos();
    const fotos = { ...FOTOS, tipo: null, universidad: null };
    assert.deepEqual(await decidir(mod, fotos), { success: true });
    assert.deepEqual((escrituras()[0]?.cuerpo as { p_fotos?: unknown }).p_fotos, fotos);
  });

  test(`${nombre}: cada texto cabe hasta 2048 letras, y si pasa lo dice`, async () => {
    const conTexto = (texto: string) => [
      ...(["selfie", "frente", "reverso"] as const).map((cual) => ({ ...FOTOS, [cual]: { ...FOTOS[cual], ruta: texto } })),
      { ...FOTOS, tipo: texto },
      { ...FOTOS, universidad: texto },
    ];
    const { mod, escrituras } = await cargarVeredictos();
    for (const fotos of conTexto("a".repeat(2049))) {
      assert.match((await decidir(mod, fotos)).error ?? "", /^Esa solicitud trae un dato demasiado largo/);
    }
    assert.deepEqual(escrituras(), []);
    for (const fotos of conTexto("a".repeat(2048))) assert.deepEqual(await decidir(mod, fotos), { success: true });
  });

  test(`${nombre}: una foto que falta o que no se pudo ensenar viaja sin version, y decide la base`, async () => {
    const { mod, escrituras } = await cargarVeredictos();
    const fotos = { ...FOTOS, frente: { ruta: FOTOS.frente.ruta, version: null }, reverso: { ruta: null, version: null } };
    assert.deepEqual(await decidir(mod, fotos), { success: true });
    assert.deepEqual((escrituras()[0]?.cuerpo as { p_fotos?: unknown }).p_fotos, fotos);
  });

  test(`${nombre}: quien no es admin no llega a la base`, async () => {
    const { mod, escrituras } = await cargarVeredictos({ esAdmin: false });
    assert.deepEqual(await decidir(mod, FOTOS), { error: "No autorizado" });
    assert.deepEqual(escrituras(), []);
  });
}
