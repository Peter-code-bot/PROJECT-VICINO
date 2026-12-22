/**
 * Editar perfil con la página y el formulario reales. Supabase, Sentry y las
 * acciones del servidor son de mentira.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";

const COMPRADOR = {
  nombre: "Ana", email: "ana@example.invalid", foto: null, bio: "La bio guardada", ubicacion: null,
  es_vendedor: false, seller_type: "casual", nombre_negocio: null, descripcion_negocio: null,
  metodos_pago_aceptados: null, trust_level: "nuevo", user_id: "u1", username: "ana",
};
const VENDEDOR = { ...COMPRADOR, es_vendedor: true };

/** El formulario montado; `respuesta` es lo que contesta guardar. */
async function montarFormulario(profile: object, respuesta: object = { success: true }) {
  const pintor = pintorDeCliente();
  const guardar = espia<[FormData]>();
  const { ProfileForm } = await cargarReal<{ ProfileForm: (props: object) => unknown }>("app/(marketplace)/perfil/profile-form.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ replace: () => {}, refresh: () => {} }) },
      "./actions": { updateProfile: async (datos: FormData) => { guardar(datos); return respuesta; }, setUsername: async () => ({}) },
      "@/lib/session-events": { invalidateSessionData: () => {} },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/perfil/inicial-de-nombre"] },
    // Sin navegador no hay formulario que leer: lo escrito llega ya como FormData.
    globales: { FormData: class { constructor(escrito: FormData) { return escrito; } } },
  });
  const pintado = pintor.montar(ProfileForm, { profile, activeProductCount: 0 });
  return {
    guardar,
    arbol: pintado.arbol,
    tocar: pintado.tocar,
    leer: () => textoDe(pintado.arbol()),
    enviar: async (campos: Record<string, string>) => {
      const escrito = new FormData();
      for (const [campo, valor] of Object.entries(campos)) escrito.set(campo, valor);
      const props = buscarElementos(pintado.arbol(), "form")[0]?.props;
      const preventDefault = espia<[]>();
      assert.equal(typeof props?.onSubmit, "function", "solo con `action`, React vacía el formulario al terminar aunque haya error");
      (props?.onSubmit as (evento: object) => void)({ preventDefault, currentTarget: escrito });
      await new Promise((seguir) => setImmediate(seguir));
      assert.equal(preventDefault.llamadas.length, 1, "sin preventDefault React lo envía otra vez por `action`");
    },
  };
}

test("quien no vende ve un enlace para empezar, no una casilla que la base siempre rechaza", async () => {
  const { arbol } = await montarFormulario(COMPRADOR);
  assert.deepEqual(buscarPorProp(arbol(), "name", "es_vendedor"), []);
  assert.equal(buscarPorProp(arbol(), "href", "/empezar-a-vender").length, 1);
});

test("quien ya vende conserva la casilla para apagarlo", async () => {
  const { arbol } = await montarFormulario(VENDEDOR);
  assert.equal(buscarPorProp(arbol(), "name", "es_vendedor")[0]?.checked, true);
  assert.deepEqual(buscarPorProp(arbol(), "href", "/empezar-a-vender"), []);
});

test("si guardar falla, sale el motivo y el formulario no se vacía", async () => {
  const formulario = await montarFormulario(COMPRADOR, { error: "Ese nombre no se puede usar" });
  await formulario.enviar({ username: "ana", nombre: "Ana", bio: "La bio nueva" });
  assert.equal(formulario.guardar.llamadas[0]?.[0].get("bio"), "La bio nueva");
  assert.match(formulario.leer(), /Ese nombre no se puede usar/);
});

test("lo enviado antes de que cargue la página no se pierde", async () => {
  // React solo retiene ese envío si el formulario tiene una función en `action`.
  const { arbol } = await montarFormulario(COMPRADOR);
  assert.equal(typeof buscarElementos(arbol(), "form")[0]?.props?.action, "function");
});

test("cancelar el aviso de desactivar tampoco vacía el formulario ni guarda", async () => {
  const formulario = await montarFormulario(VENDEDOR);
  await formulario.enviar({ username: "ana", nombre: "Ana", bio: "La bio nueva" });
  assert.match(formulario.leer(), /tus publicaciones se pausarán/);
  await formulario.tocar("Cancelar");
  assert.doesNotMatch(formulario.leer(), /tus publicaciones se pausarán/);
  assert.deepEqual(formulario.guardar.llamadas, []);
});

/** La página, con lo que contesta la lectura del perfil. */
async function abrirPagina(lectura: { data: object | null; error: object | null }) {
  const Formulario = () => null;
  const sentry = sentryEspia();
  const consulta = {
    select: () => consulta,
    eq: () => consulta,
    single: async () => lectura,
    then: (seguir: (valor: object) => void) => seguir({ count: 3 }),
  };
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<unknown> }>("app/(marketplace)/perfil/editar/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (destino: string) => assert.fail(`no tenía que ir a ${destino}`) },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: "u1", email: "ana@example.invalid" } } }) },
          from: () => consulta,
        }),
      },
      "../profile-form": { ProfileForm: Formulario },
    },
    aislarEntrada: { reales: [] },
    globales: { console: { error: () => {} } },
  });
  const arbol = await Pagina({ searchParams: Promise.resolve({}) });
  return { arbol, sentry, formularios: buscarElementos(arbol, Formulario) };
}

const CORTE = { code: "57014", message: "canceling statement due to statement timeout" };

for (const [caso, error] of [["falla", CORTE], ["no trae nada", null]] as const) {
  test(`si la lectura del perfil ${caso}, no sale un formulario vacío que al guardarse borre datos`, async () => {
    const { arbol, sentry, formularios } = await abrirPagina({ data: null, error });
    assert.deepEqual(formularios, []);
    assert.match(textoDe(arbol), /No pudimos cargar tu perfil/);
    assert.equal(buscarPorProp(arbol, "href", "/perfil/editar")[0]?.prefetch, false);
    assert.equal(sentry.captureException.llamadas.length, 1);
  });
}

test("con el perfil leído, el formulario recibe lo guardado", async () => {
  const { sentry, formularios } = await abrirPagina({ data: VENDEDOR, error: null });
  const props = formularios[0]?.props as { profile: { bio: string }; activeProductCount: number };
  assert.equal(props.profile.bio, "La bio guardada");
  assert.equal(props.activeProductCount, 3);
  assert.deepEqual(sentry.captureException.llamadas, []);
});
