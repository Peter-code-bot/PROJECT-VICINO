/** La pantalla de Solicitudes tiene dos caras: lo que piden cerca y lo que pidió esta cuenta. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const Vacia = () => null;

interface Lista { userId: string; revision: number; fresh: boolean; onPedir(): void; onPublicada(): void }

async function abrir(consulta: string, { userId = "yo", conUbicacion = true, nextTarda = false } = {}) {
  let busqueda = new URLSearchParams(consulta);
  const reemplazos: string[] = [];
  const window = { history: { replaceState: (_: unknown, __: string, ruta: string) => {
    reemplazos.push(ruta);
    if (!nextTarda) busqueda = new URLSearchParams(ruta.split("?")[1]);
  } } };
  const sesion = new Map<string, unknown>();
  const [SelectorDeSolicitudes, MisSolicitudes, ActivateLocationCard, CreateRequestDrawer] = [() => null, () => null, () => null, () => null];
  const pintor = pintorDeCliente();
  const { SolicitudesFeed } = await cargarReal<typeof import("./solicitudes-feed")>("components/solicitudes/solicitudes-feed.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { usePathname: () => "/", useSearchParams: () => busqueda, useRouter: () => ({}) },
      "@/components/layout/session-data-provider": {
        useSessionUI: (clave: string, inicial: unknown) => [sesion.has(clave) ? sesion.get(clave) : inicial, (valor: unknown) => { sesion.set(clave, valor); }],
      },
      "@/components/rankings/activate-location-card": { ActivateLocationCard },
      "@/components/shared/filtro-categorias-drawer": { FiltroCategoriasDrawer: Vacia },
      "./create-request-drawer": { CreateRequestDrawer },
      "./mis-solicitudes": { MisSolicitudes },
      "./selector-de-solicitudes": { SelectorDeSolicitudes },
    },
    aislarEntrada: { reales: ["react/jsx-runtime", "@vicino/shared", "@/lib/cortar-texto", "@/lib/solicitudes/request-navigation"] },
    globales: { window },
  });
  const pantalla = pintor.montar(SolicitudesFeed, { userLat: conUbicacion ? 19.05 : null, userLng: conUbicacion ? -98.2 : null, radiusMeters: 5000, userId } as Parameters<typeof SolicitudesFeed>[0]);
  // Como React: si al pintarse cambió su propio estado, se vuelve a pintar.
  const pintar = () => { pantalla.arbol(); return pantalla.arbol(); };
  const una = <P,>(componente: unknown) => buscarElementos(pintar(), componente)[0]?.props as P | undefined;
  return {
    reemplazos,
    llegar: (otra: string) => { busqueda = new URLSearchParams(otra); },
    selector: () => una<{ vista: string; onCambiar(vista: string): void }>(SelectorDeSolicitudes),
    lista: () => una<Lista>(MisSolicitudes),
    hoja: () => una<{ onCreated(): void }>(CreateRequestDrawer),
    pideUbicacion: () => una(ActivateLocationCard) !== undefined,
    /** Lo que es solo de «Cerca de ti»: su frase y el filtro de categorías. */
    deCerca: () => [/Publica lo que necesitas/.test(textoDe(pintar())), una(Vacia) !== undefined],
  };
}

test("se abre en lo de cerca, y al elegir «Mis solicitudes» cambia en el acto aunque Next tarde", async () => {
  const pantalla = await abrir("feed=solicitudes&request_collection=1&request_cat=comida", { nextTarda: true });
  assert.deepEqual([pantalla.selector()?.vista, pantalla.lista(), pantalla.deCerca()], ["cerca", undefined, [true, true]]);
  pantalla.selector()?.onCambiar("mias");
  assert.deepEqual(pantalla.reemplazos, ["/?feed=solicitudes&tab=mias"]);
  assert.deepEqual([pantalla.selector()?.vista, pantalla.lista()?.userId, pantalla.lista()?.fresh, pantalla.deCerca()], ["mias", "yo", true, [false, false]]);
  pantalla.selector()?.onCambiar("cerca");
  assert.deepEqual([pantalla.selector()?.vista, pantalla.lista()], ["cerca", undefined]);
});

test("desde su dirección se abre directo, donde se había quedado", async () => {
  const pantalla = await abrir("feed=solicitudes&tab=mias");
  assert.deepEqual([pantalla.selector()?.vista, pantalla.lista()?.fresh], ["mias", false]);
});

test("si la dirección cambia por otro lado, manda ella", async () => {
  const pantalla = await abrir("feed=solicitudes");
  pantalla.selector()?.onCambiar("mias");
  assert.equal(pantalla.selector()?.vista, "mias");
  pantalla.llegar("feed=solicitudes");
  assert.deepEqual([pantalla.selector()?.vista, pantalla.lista()], ["cerca", undefined], "volver a tocar «Solicitudes» lleva a lo de cerca");
  pantalla.llegar("feed=solicitudes&tab=mias");
  assert.equal(pantalla.lista()?.fresh, false, "así no se acaba de elegir: se abre donde se había quedado");
});

test("no hace falta ubicación para ver las propias", async () => {
  const pantalla = await abrir("feed=solicitudes&tab=mias", { conUbicacion: false });
  assert.deepEqual([pantalla.lista()?.userId, pantalla.pideUbicacion()], ["yo", false]);
  assert.equal((await abrir("feed=solicitudes", { conUbicacion: false })).pideUbicacion(), true);
});

test("sin sesión no aparece, ni con su dirección", async () => {
  const pantalla = await abrir("feed=solicitudes&tab=mias", { userId: "" });
  assert.deepEqual([pantalla.selector(), pantalla.lista()], [undefined, undefined]);
});

test("desde la lista vacía se puede pedir algo, y lo que se publica la pone al día", async () => {
  const pantalla = await abrir("feed=solicitudes&tab=mias");
  assert.equal(pantalla.hoja(), undefined);
  pantalla.lista()?.onPedir();
  pantalla.hoja()?.onCreated();
  assert.deepEqual([pantalla.hoja(), pantalla.lista()?.revision], [undefined, 1]);
  pantalla.lista()?.onPublicada();
  assert.equal(pantalla.lista()?.revision, 2, "también al volver a pedir una");
});

test("el selector avisa solo cuando cambia, y a algo que existe", async () => {
  const SegmentedControl = () => null;
  const { SelectorDeSolicitudes } = await cargarReal<typeof import("./selector-de-solicitudes")>("components/solicitudes/selector-de-solicitudes.tsx", {
    stubs: { glisse: { SegmentedControl }, "@/lib/haptics": { hapticSelection: () => {} } },
  });
  const cambios = espia<[string]>();
  const { props } = buscarElementos(SelectorDeSolicitudes({ vista: "cerca", onCambiar: cambios }), SegmentedControl)[0]!;
  assert.deepEqual([props?.["aria-label"], props?.value, (props?.items as Array<{ label: string }>).map(({ label }) => label)], ["Qué solicitudes ver", "cerca", ["Cerca de ti", "Mis solicitudes"]]);
  for (const valor of ["cerca", "otra", "mias"]) (props?.onValueChange as (valor: string) => void)(valor);
  assert.deepEqual(cambios.llamadas, [["mias"]]);
});
