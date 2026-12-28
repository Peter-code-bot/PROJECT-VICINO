/**
 * La foto que se cambia por otra durante el alta: se quedaba guardada en el almacén. Se borra, pero
 * nunca la que el perfil está usando, y solo cuando el servidor confirmó la nueva.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

const url = (foto: string) => `https://supabase-falso.invalid/avatars/${foto}.jpg`;
const esperar = () => new Promise((seguir) => setTimeout(seguir, 5));

async function montar({ fotoDelPerfil = "", guardar = async () => undefined }: { fotoDelPerfil?: string; guardar?: () => Promise<unknown> } = {}) {
  const pintor = pintorDeCliente();
  const borradas: string[] = [];
  const limpiezas: Array<() => void> = [];
  const useEffect = (efecto: () => void | (() => void), dependencias: unknown[]) => {
    const previas = (pintor.react.useRef as (inicial: null) => { current: unknown[] | null })(null);
    if (previas.current?.every((valor, i) => Object.is(valor, dependencias[i]))) return;
    previas.current = dependencias;
    const limpiar = efecto();
    if (limpiar) limpiezas.push(limpiar);
  };
  const profile = { onboarding_camino: "explorar", onboarding_paso: "foto", seller_type: "casual", foto: fotoDelPerfil, nombre: "Lupe" };
  const draft = { foto: fotoDelPerfil, nombre: "Lupe", bio: "", pagos: [], intereses: [], username: "lupe" };
  const session = {
    profile, draft, ready: false, blocked: false, busy: false, pending: 0, finalPending: false, notificacionesResueltas: false,
    update: (campo: string, valor: string) => { session.draft = { ...session.draft, [campo]: valor }; },
    discardStep: () => { session.draft = { ...session.draft, foto: session.profile.foto }; },
    /** Como la de verdad: el perfil cambia cuando el servidor contesta. */
    checkpoint: async (_de: string, _a: string, _camino: string, campos: { foto?: string } = {}) => {
      if (campos.foto === undefined) return;
      await guardar();
      session.profile = { ...session.profile, foto: campos.foto };
    },
  };
  const { CompletarPerfil } = await cargarReal<{ CompletarPerfil: (props: object) => unknown }>("app/(onboarding)/completar-perfil/completar-perfil.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect, useMemo: (calcular: () => unknown) => calcular(), startTransition: (tarea: () => void) => tarea() },
      "next/dynamic": { default: () => () => null },
      "next/navigation": { useRouter: () => ({ prefetch() {}, push() {} }), usePathname: () => "/completar-perfil/foto", useSearchParams: () => new URLSearchParams() },
      "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" }, setManualPosition() {} }) },
      "@/lib/onboarding/client-metrics": { startOnboardingNavigation() {}, finishOnboardingNavigation: () => () => undefined },
      "./onboarding-session": { useOnboardingSession: () => session },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/onboarding/steps", "@/lib/onboarding/draft", "@/lib/perfil/inicial-de-nombre", "@/lib/errores/traducir"] },
    globales: {
      window: { location: { pathname: "/completar-perfil/foto", search: "" }, history: { pushState() {} }, setTimeout: () => 0, clearTimeout() {} },
      requestAnimationFrame: () => 0, cancelAnimationFrame() {}, navigator: {},
    },
  });
  const pintado = pintor.montar(CompletarPerfil, {});
  pintado.arbol();
  session.ready = true;
  const entregar = () => buscarPorProp(pintado.arbol(), "conRecorte", true)[0]!.onUploadSuccess as (foto: string, descartar: () => void) => void;
  return {
    borradas, session, entregar,
    subir: (foto: string, recibir = entregar()) => recibir(url(foto), () => { borradas.push(foto); }),
    continuar: async () => {
      const [formulario] = buscarElementos(pintado.arbol(), "form");
      (formulario!.props!.onSubmit as (evento: object) => void)({ preventDefault() {} });
      await esperar();
      pintado.arbol();
    },
    omitir: async () => {
      const [pantalla] = buscarPorProp(pintado.arbol(), "title", "Agrega tu foto");
      const [acciones] = buscarPorProp(pantalla?.footer, "form", "onboarding-question");
      (acciones!.onSkip as () => void)();
      await esperar();
      pintado.arbol();
    },
    salir: () => { for (const limpiar of limpiezas) limpiar(); },
  };
}

test("cambiar la foto antes de continuar borra la que se cambió, y no la elegida", async () => {
  const pantalla = await montar();
  pantalla.subir("una");
  assert.deepEqual(pantalla.borradas, []);
  pantalla.subir("dos");
  assert.deepEqual(pantalla.borradas, ["una"]);
  await pantalla.continuar();
  assert.equal(pantalla.session.profile.foto, url("dos"));
  assert.deepEqual(pantalla.borradas, ["una"]);
});

test("regresar y cambiar la que ya se guardó la borra solo cuando el perfil ya usa la nueva", async () => {
  let contestar: () => void = () => undefined;
  const espera = new Promise<void>((listo) => { contestar = listo; });
  let tarda = false;
  const pantalla = await montar({ guardar: async () => (tarda ? espera : undefined) });
  pantalla.subir("una");
  await pantalla.continuar();
  pantalla.subir("dos");
  assert.deepEqual(pantalla.borradas, [], "el perfil la está usando");
  tarda = true;
  await pantalla.continuar();
  assert.deepEqual(pantalla.borradas, [], "el servidor aún no confirma la nueva");
  contestar();
  await esperar();
  pantalla.entregar();
  assert.deepEqual(pantalla.borradas, ["una"]);
});

test("si no se sabe cuál quedó guardada, no se borra ninguna de las que se mandaron", async () => {
  const pantalla = await montar({ guardar: async () => { throw new TypeError("Failed to fetch"); } });
  pantalla.subir("una");
  await pantalla.continuar();
  pantalla.subir("dos");
  await pantalla.continuar();
  pantalla.salir();
  assert.deepEqual(pantalla.borradas, []);
});

test("omitir borra la que se subió y no se usó, y deja la del perfil", async () => {
  const pantalla = await montar();
  pantalla.subir("una");
  await pantalla.continuar();
  pantalla.subir("dos");
  await pantalla.omitir();
  assert.deepEqual(pantalla.borradas, ["dos"]);
  assert.equal(pantalla.session.draft.foto, url("una"));
});

test("al salir se conserva la elegida, que el avance guardado recupera; la que termina de subir después se borra", async () => {
  const pantalla = await montar();
  const recibir = pantalla.entregar();
  pantalla.subir("una");
  pantalla.salir();
  assert.deepEqual(pantalla.borradas, []);
  pantalla.subir("dos", recibir);
  assert.deepEqual(pantalla.borradas, ["dos"]);
  assert.equal(pantalla.session.draft.foto, url("una"));
});

test("la foto que el perfil ya tenía de antes no se toca", async () => {
  const pantalla = await montar({ fotoDelPerfil: url("de-antes") });
  pantalla.subir("una");
  await pantalla.continuar();
  assert.deepEqual(pantalla.borradas, []);
});
