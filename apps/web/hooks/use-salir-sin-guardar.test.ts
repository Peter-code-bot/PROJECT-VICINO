/**
 * Editar el perfil y tocar «Volver» o una pestaña de abajo tiraba lo escrito sin preguntar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";

interface Pregunta { open: boolean; onClose: () => void; onConfirmar: () => void }
type Oyente = (evento: object) => void;

class Enlace {
  target = "";
  constructor(public href: string, private atributos: Record<string, string> = {}) { this.target = atributos.target ?? ""; }
  closest() { return this; }
  hasAttribute(nombre: string) { return nombre in this.atributos; }
}

async function montar(cambios: { hay: boolean }) {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const oyentes = new Map<string, Oyente>();
  const push = espia<[string]>();
  const back = espia<[]>();
  const { useSalirSinGuardar } = await cargarReal<{ useSalirSinGuardar: (hay: () => boolean, texto: string) => { props: Pregunta } }>("hooks/use-salir-sin-guardar.tsx", {
    stubs: { react, "next/navigation": { useRouter: () => ({ push }) } },
    aislarEntrada: { reales: ["@/lib/navigation/al-regresar"] },
    globales: {
      Element: Enlace,
      HTMLElement: Enlace,
      document: { activeElement: null },
      window: {
        location: { href: "https://x.invalid/perfil/editar", origin: "https://x.invalid", pathname: "/perfil/editar", search: "" },
        history: { back },
        addEventListener: (tipo: string, oyente: Oyente) => oyentes.set(tipo, oyente),
        removeEventListener: (tipo: string) => oyentes.delete(tipo),
      },
    },
  });
  const pantalla = pintor.montar(() => useSalirSinGuardar(() => cambios.hay, "Se va a perder."), {});
  pantalla.arbol();
  correr();
  const lanzar = (tipo: string, extra: object = {}) => {
    const detenido = espia<[]>();
    const evento = { button: 0, preventDefault: detenido, stopPropagation: () => undefined, ...extra };
    oyentes.get(tipo)!(evento);
    return { detenido: detenido.llamadas.length > 0, evento: evento as { returnValue?: string } };
  };
  return {
    push, back, lanzar,
    pregunta: () => (pantalla.arbol() as { props: Pregunta }).props,
    tocar: (href: string, atributos?: Record<string, string>, extra: object = {}) => lanzar("click", { target: new Enlace(href, atributos), ...extra }).detenido,
  };
}

test("con algo sin guardar, un enlace pregunta y solo sale si se confirma", async () => {
  const { tocar, pregunta, push } = await montar({ hay: true });
  assert.equal(tocar("https://x.invalid/perfil?tab=reviews"), true);
  assert.equal(pregunta().open, true);
  pregunta().onClose();
  assert.equal(pregunta().open, false);
  assert.deepEqual(push.llamadas, [], "se queda editando");

  tocar("https://x.invalid/perfil?tab=reviews");
  pregunta().onConfirmar();
  assert.deepEqual(push.llamadas, [["/perfil?tab=reviews"]]);
  assert.equal(pregunta().open, false);
});

test("si no cambió nada, no pregunta", async () => {
  const cambios = { hay: false };
  const { tocar, lanzar, pregunta } = await montar(cambios);
  assert.equal(tocar("https://x.invalid/perfil"), false);
  assert.equal(lanzar("vicino:al-regresar").detenido, false);
  assert.equal(lanzar("beforeunload").detenido, false);
  assert.equal(pregunta().open, false);
  cambios.hay = true;
  assert.equal(tocar("https://x.invalid/perfil"), true, "se mira al salir, no al abrir");
});

test("no estorba a lo que no saca de la pantalla", async () => {
  const { tocar, lanzar } = await montar({ hay: true });
  assert.equal(tocar("https://otro.invalid/"), false, "otro sitio");
  assert.equal(tocar("https://x.invalid/perfil", { target: "_blank" }), false, "otra pestaña");
  assert.equal(tocar("https://x.invalid/perfil", {}, { ctrlKey: true }), false, "otra pestaña, con el teclado");
  assert.equal(tocar("https://x.invalid/perfil/editar#bio"), false, "la misma pantalla");
  assert.equal(lanzar("click", { target: {} }).detenido, false);
});

test("al cerrar o recargar la pestaña también pregunta, con el aviso del navegador", async () => {
  const { lanzar } = await montar({ hay: true });
  const { detenido, evento } = lanzar("beforeunload");
  assert.deepEqual([detenido, evento.returnValue], [true, ""]);
});

test("el «atrás» de Android pregunta, y al confirmar regresa", async () => {
  const { lanzar, pregunta, back } = await montar({ hay: true });
  assert.equal(lanzar("vicino:al-regresar").detenido, true);
  assert.equal(pregunta().open, true);
  assert.equal(back.llamadas.length, 0);
  pregunta().onConfirmar();
  assert.equal(back.llamadas.length, 1);
});

test("el botón «atrás» de Android le avisa a la pantalla y no regresa si ella lo detiene", async () => {
  let alRegresar: (evento: { canGoBack: boolean }) => Promise<void> = () => assert.fail("no escuchó el botón");
  const back = espia<[]>();
  const avisos: string[] = [];
  let detener = true;
  const { CapacitorInit } = await cargarReal<{ CapacitorInit: () => unknown }>("components/capacitor-init.tsx", {
    stubs: {
      react: { useEffect: (efecto: () => void) => { efecto(); } },
      "@capacitor/browser": { Browser: {} },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } },
      "@capacitor/splash-screen": { SplashScreen: { hide: async () => undefined } },
      "@capacitor/app": { App: { addListener: async (_: string, oyente: typeof alRegresar) => { alRegresar = oyente; return { remove: async () => undefined }; } } },
      "@capacitor/status-bar": {},
      "@capacitor/keyboard": {},
      "@/lib/realtime/pausa-en-segundo-plano": { iniciarPausaNativa: () => ({ remove: async () => undefined }) },
      "@/lib/realtime/canales-gestionados": { canalesGestionados: () => [] },
      "@/lib/supabase/client": { createClient: () => ({}) },
    },
    aislarEntrada: { reales: ["@/lib/navigation/al-regresar"] },
    globales: {
      window: {
        location: { href: "https://x.invalid/perfil/editar" },
        history: { back },
        dispatchEvent: ({ type }: Event) => { avisos.push(type); return !detener; },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      document: { body: { classList: { add: () => undefined, remove: () => undefined } }, documentElement: { classList: { add: () => undefined } }, querySelector: () => null },
      console: { ...console, error: () => undefined, warn: () => undefined },
    },
  });
  CapacitorInit();
  for (let i = 0; i < 20; i += 1) await new Promise((seguir) => setImmediate(seguir));
  await alRegresar({ canGoBack: true });
  assert.deepEqual([avisos, back.llamadas.length], [["vicino:al-regresar"], 0]);
  detener = false;
  await alRegresar({ canGoBack: true });
  assert.equal(back.llamadas.length, 1);
});
