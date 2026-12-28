/**
 * Quien no da el permiso de ubicación tiene que poder elegir su zona a mano ahí
 * mismo. Rankings, Solicitudes y Comunidades solo ofrecían el GPS: con el permiso
 * negado, esas pantallas se quedaban sin salida.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";

type Modulo = typeof import("./hoja-de-zona");

const Hoja = () => null;

/** El botón y la hoja, con un React que guarda su estado y sí corre los efectos. */
async function abrir(haySesion = true, red = { hay: true }) {
  const memoria: unknown[] = [];
  let turno = 0;
  let ruta = "/rankings";
  const window = new EventTarget();
  const pedidos: string[] = [];
  const avisos: string[] = [];
  let llegadas = 0;
  const bajar = Object.assign(async () => { if (red.hay) llegadas += 1; return Hoja; }, { yaLlego: () => llegadas > 0 });
  const modulo = await cargarReal<Modulo>("components/home/hoja-de-zona.tsx", {
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = turno++;
          if (!(n in memoria)) memoria[n] = inicial;
          return [memoria[n], (valor: unknown) => { memoria[n] = typeof valor === "function" ? valor(memoria[n]) : valor; }];
        },
        useRef: (inicial: unknown) => {
          const n = turno++;
          return (memoria[n] ??= { current: inicial });
        },
        useEffect: (efecto: () => void | (() => void), depende: unknown[]) => {
          const n = turno++;
          const antes = memoria[n] as { depende: unknown[]; limpiar: void | (() => void) } | undefined;
          if (antes && antes.depende.every((valor, i) => valor === depende[i])) return;
          antes?.limpiar?.();
          memoria[n] = { depende, limpiar: efecto() };
        },
      },
      "next/navigation": { usePathname: () => ruta },
      "next/dynamic": { default: () => Hoja },
      "./pestana-diferida": { bajarPestana: () => bajar },
      sonner: { toast: { error: (texto: string) => { avisos.push(texto); } } },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ haySesion, pedirSesion: (motivo: string) => { pedidos.push(motivo); return haySesion; } }) },
      "@/components/ui/button": { Button: "button" },
    },
    globales: { window },
  });
  const pintar = () => { turno = 0; return modulo.HojaDeZona(); };
  const [boton] = buscarElementos(modulo.ElegirZona({}), "button");
  assert.ok(boton, "hay un botón");
  return {
    pedidos,
    avisos,
    nombre: textoDe(boton),
    tocar: async () => { (boton.props?.onClick as () => void)(); await new Promise((listo) => setTimeout(listo)); },
    ir: (otra: string) => { ruta = otra; pintar(); },
    hoja: () => buscarElementos(pintar(), Hoja)[0]?.props as { open: boolean; onClose: () => void } | undefined,
  };
}

test("«Elegir mi zona» abre la hoja, que no se carga hasta que alguien la pide", async () => {
  const pantalla = await abrir();
  assert.equal(pantalla.nombre, "Elegir mi zona");
  assert.equal(pantalla.hoja(), undefined);
  await pantalla.tocar();
  assert.equal(pantalla.hoja()?.open, true);
});

test("si no se pudo bajar, lo dice y al tocar otra vez se abre", async () => {
  const red = { hay: false };
  const pantalla = await abrir(true, red);
  pantalla.hoja();
  await pantalla.tocar();
  assert.equal(pantalla.hoja(), undefined);
  assert.deepEqual(pantalla.avisos, ["No se pudo abrir. Revisa tu conexión e inténtalo de nuevo."]);
  red.hay = true;
  await pantalla.tocar();
  assert.equal(pantalla.hoja()?.open, true);
  assert.equal(pantalla.avisos.length, 1);
});

test("si al bajar ya cambió de pantalla, no se abre encima de la otra", async () => {
  const pantalla = await abrir();
  pantalla.hoja();
  const tocada = pantalla.tocar();
  pantalla.ir("/comunidades");
  await tocada;
  assert.equal(pantalla.hoja(), undefined);
});

test("al cerrarla sigue puesta, para que se vea cómo se va, y se puede volver a abrir", async () => {
  const pantalla = await abrir();
  pantalla.hoja();
  await pantalla.tocar();
  pantalla.hoja()?.onClose();
  assert.equal(pantalla.hoja()?.open, false);
  await pantalla.tocar();
  assert.equal(pantalla.hoja()?.open, true);
});

test("al cambiar de pantalla se cierra: el marco sigue puesto y se quedaba encima de la otra", async () => {
  const pantalla = await abrir();
  pantalla.hoja();
  pantalla.ir("/comunidades");
  assert.equal(pantalla.hoja(), undefined, "si nadie la pidió, cambiar de pantalla no la descarga");
  await pantalla.tocar();
  assert.equal(pantalla.hoja()?.open, true);
  pantalla.ir("/rankings");
  assert.equal(pantalla.hoja()?.open, false);
});

test("sin cuenta manda a iniciar sesión, como el selector de Inicio, y no abre nada", async () => {
  const pantalla = await abrir(false);
  pantalla.hoja();
  await pantalla.tocar();
  assert.equal(pantalla.pedidos.length, 1);
  assert.equal(pantalla.hoja(), undefined);
});

test("la hoja vive en el marco de la app: al elegir zona, la pantalla que la pidió ya es otra", async () => {
  const HojaDeZona = () => null;
  const { cliente } = crearSupabaseFalso({ usuario: null, rpc: { avisos_legales_pendientes: () => ({ status: 200, body: [] }) } });
  const { default: Marco } = await cargarReal<{ default: (p: { children: null }) => Promise<unknown> }>("app/(marketplace)/layout.tsx", {
    stubs: {
      "@sentry/nextjs": { captureException: () => {} },
      "next/headers": { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/home/hoja-de-zona": { HojaDeZona },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/navigation/rutas-legales", "@/lib/auth/confirmacion-legal"] },
  });
  assert.equal(buscarElementos(await Marco({ children: null }), HojaDeZona).length, 1);
});

const ElegirZona = () => createElement("i", { id: "elegir-zona" });

test("Rankings y Solicitudes la ofrecen junto a «Activar ubicación»", async () => {
  const { ActivateLocationCard } = await cargarReal<typeof import("../rankings/activate-location-card")>("components/rankings/activate-location-card.tsx", {
    stubs: { "next/navigation": { useRouter: () => ({}) }, "@/components/home/hoja-de-zona": { ElegirZona } },
  });
  const html = renderToStaticMarkup(createElement(ActivateLocationCard, {}));
  assert.match(html, /Activar ubicación.*elegir-zona/);
});

test("Descubrir comunidades también, y dice que sirve cualquiera de las dos", async () => {
  const { ComunidadesFeed } = await cargarReal<typeof import("../comunidades/comunidades-feed")>("components/comunidades/comunidades-feed.tsx", {
    stubs: {
      "@/app/(marketplace)/comunidades/actions": { cancelarSolicitud: async () => ({}) },
      "@/components/home/hoja-de-zona": { ElegirZona },
      glisse: { Button: () => null },
      "./sub-tabs": { SubTabs: () => null },
      "./muro-comunidad": { MuroComunidad: () => null },
      "./community-carousel": { CommunityCarousel: () => null },
      "./fundar-drawer": { FundarDrawer: () => null },
      "./publicaciones-guardadas": { AccesoPublicacionesGuardadas: () => null, PublicacionesGuardadas: () => null },
    },
  });
  const pintar = (userLat: number | null, userLng: number | null) => renderToStaticMarkup(createElement(ComunidadesFeed, {
    user: { id: "yo", nombre: "Yo", foto: null }, userLat, userLng, initialTab: "descubrir", muro: { posts: [], cursor: null },
    mias: [], misSolicitudes: [], cercanas: userLat === null ? null : [], cuota: { puede_fundar: true, siguiente_en: null, motivo: null, fundadas_vivas: 0, tope_vivas: 3 },
  }));
  const sinZona = pintar(null, null);
  assert.match(sinZona, /Usar mi ubicación.*elegir-zona/);
  assert.match(sinZona, /Dinos dónde estás/);
  // Por su nombre se busca aunque no se sepa dónde estás.
  assert.match(sinZona, /Busca una comunidad por su nombre/);
  assert.doesNotMatch(pintar(19.05, -98.2), /elegir-zona/);
});
