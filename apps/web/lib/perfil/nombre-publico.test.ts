/**
 * El nombre público se escribe en cuatro pantallas y ninguna acepta un correo.
 * Aquí va cada acción real contra una base que solo apunta lo que le mandan.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NEGOCIO_CON_CORREO, NOMBRE_CON_CORREO, nombreSinCorreo } from "@vicino/shared";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";

const UID = "00000000-0000-4000-8000-000000000001";
const OPERACION = "10000000-0000-4000-8000-000000000001";
const CON_CORREO = ["ana@example.com", " Ana@Example.COM ", "Ana (ana@example.com)", "ventas@tacos.com.mx", "ana+citas@example.com Tacos"];
const SIN_CORREO = ["Ana López", "Tacos @ Centro", "@ana_lopez", "L@s Comadres", "Dr. Ruiz @ Clínica S.A.", "Pan 2x1 a las 5.30", "3 @ 10.50", ""];

test("lleva un correo lo que tiene su forma en cualquier parte, y una arroba suelta no lo es", () => {
  for (const nombre of CON_CORREO) assert.equal(nombreSinCorreo(nombre), false, nombre);
  for (const nombre of SIN_CORREO) assert.equal(nombreSinCorreo(nombre), true, nombre);
});

test("un texto enorme se revisa igual de rápido", () => {
  // Las acciones reciben lo que les manden: el largo se comprueba en el mismo paso, no antes.
  const antes = performance.now();
  for (const texto of ["a".repeat(3e4), "a@".repeat(3e4), `a@${"b".repeat(3e4)}`, `a@${"b.".repeat(3e4)}`]) nombreSinCorreo(texto);
  assert.ok(performance.now() - antes < 1_000);
});

/** Una base donde todo sale bien y que apunta los datos que se le mandan guardar. */
function base(perfil: Record<string, unknown> = {}) {
  const mandado: Array<Record<string, unknown>> = [];
  const cliente = {
    auth: {
      getUser: async () => ({ data: { user: { id: UID } } }),
      signUp: async ({ options }: { options: { data: Record<string, unknown> } }) => {
        mandado.push(options.data);
        return { data: { user: { identities: [{ id: "nueva" }] }, session: null }, error: null };
      },
    },
    // Los pasos de «Completar perfil» viajan dentro de p_fields.
    rpc: async (_nombre: string, { p_fields, ...datos }: Record<string, unknown>) => {
      mandado.push({ ...datos, ...(p_fields as Record<string, unknown> | undefined) });
      return { data: null, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: perfil, error: null }) }) }) }),
  };
  const libre = async () => ({ ok: true });
  const stubs = {
    "@/lib/supabase/server": { createClient: async () => cliente },
    "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async () => ({ data: false, error: null }) }) },
    "@/lib/session-auth": { usuarioOInvitado: async () => null },
    "@/lib/auth/registro-exclusivo": { reservarRegistro: async () => ({ vigente: () => true, liberar: async () => undefined }) },
    "@/lib/rate-limit": { enforce: libre, enforceStrict: libre, getClientIp: () => "192.0.2.1" },
    "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, delete: () => undefined }) },
    "next/navigation": { redirect: (destino: string) => assert.fail(`redirigió a ${destino}`) },
    "@sentry/nextjs": sentryEspia(),
  };
  return { mandado, stubs };
}

const formulario = (campos: Record<string, string>) => {
  const datos = new FormData();
  for (const [campo, valor] of Object.entries(campos)) datos.set(campo, valor);
  return datos;
};

type Stubs = ReturnType<typeof base>["stubs"];
type Puerta = { aviso: string; guardar: (nombre: string, stubs: Stubs) => Promise<object>; campo: string };

const checkpoint = async (fields: Record<string, string>, stubs: Stubs) => {
  const acciones = await cargarReal<typeof import("../../app/(onboarding)/completar-perfil/actions")>("app/(onboarding)/completar-perfil/actions.ts", { stubs });
  return acciones.guardarCheckpointOnboarding({
    operationId: OPERACION, expectedUserId: UID, expectedRevision: 0, fromStep: "nombre", nextStep: "foto", camino: "vender", fields,
  });
};
const editarPerfil = async (campos: Record<string, string>, stubs: Stubs) => {
  const acciones = await cargarReal<typeof import("../../app/(marketplace)/perfil/actions")>("app/(marketplace)/perfil/actions.ts", { stubs });
  return acciones.updateProfile(formulario(campos));
};

const PUERTAS: Record<string, Puerta> = {
  "el registro": {
    aviso: NOMBRE_CON_CORREO,
    guardar: async (nombre, stubs) => {
      const acciones = await cargarReal<typeof import("../../app/(auth)/actions")>("app/(auth)/actions.ts", { stubs });
      const resultado: { error?: string; invalidInput?: boolean } = await acciones.signUp("ana@example.com", "una-de-prueba", nombre);
      // El formulario solo enseña el aviso tal cual si viene marcado como un dato mal escrito.
      assert.equal(Boolean(resultado.error), resultado.invalidInput === true);
      return resultado;
    },
    campo: "full_name",
  },
  "«Completar perfil», tu nombre": { aviso: NOMBRE_CON_CORREO, guardar: (nombre, stubs) => checkpoint({ nombre }, stubs), campo: "nombre" },
  "«Completar perfil», tu negocio": { aviso: NEGOCIO_CON_CORREO, guardar: (nombre_negocio, stubs) => checkpoint({ nombre_negocio }, stubs), campo: "nombre_negocio" },
  "«Editar perfil», tu nombre": { aviso: NOMBRE_CON_CORREO, guardar: (nombre, stubs) => editarPerfil({ nombre }, stubs), campo: "p_nombre" },
  "«Editar perfil», tu tienda": {
    aviso: NEGOCIO_CON_CORREO,
    guardar: (nombre_negocio, stubs) => editarPerfil({ nombre: "Ana", es_vendedor: "on", seller_type: "business", nombre_negocio }, stubs),
    campo: "p_nombre_negocio",
  },
  "«Empezar a vender»": {
    aviso: NEGOCIO_CON_CORREO,
    guardar: async (nombreNegocio, stubs) => {
      const acciones = await cargarReal<typeof import("../../app/(onboarding)/empezar-a-vender/actions")>("app/(onboarding)/empezar-a-vender/actions.ts", { stubs });
      return acciones.activarModoVendedor({ categoria: "comida", tipo: "business", nombreNegocio });
    },
    campo: "p_nombre_negocio",
  },
};

for (const [puerta, { aviso, guardar, campo }] of Object.entries(PUERTAS)) {
  test(`${puerta}: un nombre con un correo se avisa y no se guarda; sin él, sí`, async () => {
    const con = base();
    const { error } = await guardar("Ana (ana@example.com)", con.stubs) as { error?: string };
    assert.equal(error, aviso);
    assert.deepEqual(con.mandado, [], "no llegó a la base");

    const sin = base();
    await guardar("Tacos @ Centro", sin.stubs);
    assert.deepEqual(sin.mandado.map((datos) => datos[campo]), ["Tacos @ Centro"]);
  });
}

test("quien ya no enseña su tienda guarda lo demás aunque el nombre que dejó ahí lleve un correo", async () => {
  // El formulario se abrió sin los campos del negocio: no se le puede pedir que corrija lo que no ve.
  const tienda = { es_vendedor: true, seller_type: "business", nombre_negocio: "ventas@example.com", descripcion_negocio: null, metodos_pago_aceptados: null };
  const { mandado, stubs } = base(tienda);
  assert.deepEqual(await editarPerfil({ nombre: "Ana", bio: "La bio nueva", es_vendedor_al_abrir: "no" }, stubs), { success: true });
  assert.equal(mandado[0]?.p_bio, "La bio nueva");
  assert.equal(mandado[0]?.p_nombre_negocio, "ventas@example.com", "se queda como estaba");
});

/** El paso del nombre en «Completar perfil», con lo que se manda a guardar y lo que se avisa. */
async function pasoDelNombre({ nombre, negocio }: { nombre: string; negocio: boolean }) {
  const pintor = pintorDeCliente();
  const guardados: unknown[][] = [];
  const perfil = { id: UID, nombre, nombre_negocio: nombre, seller_type: negocio ? "business" : "casual", onboarding_camino: "vender", onboarding_paso: "nombre", has_seen_onboarding: false, es_vendedor: false };
  const sesion = {
    profile: perfil, draft: { nombre, nombreNegocio: nombre, descripcionNegocio: "", bio: "", username: "ana", foto: "", categoria: null, tipo: perfil.seller_type, pagos: [], intereses: [] },
    ready: true, busy: false, blocked: false, pending: 0, error: "", conflict: false, uncertain: false, finalPending: false, notificacionesResueltas: false,
    update: () => undefined, discardStep: () => undefined, checkpoint: async (...que: unknown[]) => { guardados.push(que); },
  };
  const ubicacion = { pathname: "/completar-perfil/nombre", search: "?camino=vender" };
  const { CompletarPerfil } = await cargarReal<{ CompletarPerfil: () => unknown }>("app/(onboarding)/completar-perfil/completar-perfil.tsx", {
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/onboarding/steps", "@/lib/onboarding/draft", "@/lib/errores/traducir"] },
    stubs: {
      react: { ...pintor.react, useMemo: (calcular: () => unknown) => calcular(), startTransition: (hacer: () => void) => hacer() },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { useRouter: () => ({}), usePathname: () => ubicacion.pathname, useSearchParams: () => new URLSearchParams(ubicacion.search) },
      "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" }, setManualPosition: () => undefined }) },
      "./onboarding-session": { useOnboardingSession: () => sesion },
    },
    globales: { window: { location: ubicacion, history: { pushState: () => undefined } } },
  });
  const pantalla = pintor.montar(CompletarPerfil as (props: object) => unknown, {});
  type Nodo = { props: Record<string, unknown> };
  const partes = () => {
    const { props } = pantalla.arbol() as Nodo;
    const [estado, formularioDelPaso] = (props.children as Nodo[]).filter(Boolean);
    return { pie: (props.footer as Nodo).props, estado: estado!.props, form: formularioDelPaso!.props };
  };
  const reposar = () => new Promise((seguir) => setTimeout(seguir, 5));
  return {
    guardados,
    aviso: () => partes().estado.error,
    seguir: async () => { (partes().form.onSubmit as (evento: object) => void)({ preventDefault() {} }); await reposar(); },
    omitir: async () => { (partes().pie.onSkip as () => void)(); await reposar(); },
  };
}

for (const [de, negocio, aviso, campo] of [
  ["tu nombre", false, NOMBRE_CON_CORREO, "nombre"],
  ["tu negocio", true, NEGOCIO_CON_CORREO, "nombre_negocio"],
] as const) {
  test(`«Completar perfil», ${de}: el aviso sale en el paso, sin dejar en cola algo que no se va a poder guardar`, async () => {
    const con = await pasoDelNombre({ nombre: "ana@example.com", negocio });
    await con.seguir();
    assert.deepEqual([con.aviso(), con.guardados], [aviso, []]);
    await con.omitir();
    assert.deepEqual(con.guardados.map(([desde, hasta]) => [desde, hasta]), [["nombre", "foto"]], "omitir el paso sigue sirviendo");

    const sin = await pasoDelNombre({ nombre: "Tacos @ Centro", negocio });
    await sin.seguir();
    assert.deepEqual([sin.aviso(), sin.guardados.map((que) => que[3])], ["", [{ [campo]: "Tacos @ Centro" }]]);
  });
}
