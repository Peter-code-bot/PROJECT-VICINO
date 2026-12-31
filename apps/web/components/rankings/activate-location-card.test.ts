/**
 * «Activar ubicación» en /rankings guardaba la zona y despues navegaba a
 * /rankings?lat=…&lng=…: la zona de la persona quedaba en la URL (historial,
 * registros, enlaces compartidos). /rankings ya la lee de la cookie, asi que
 * basta con volver a pintar la ruta. Y una sola vez: al guardar una zona nueva
 * ya la refresca el proveedor de sesion que envuelve el marketplace.
 *
 * La tarjeta decia ademas «No guardamos tus coordenadas», y no era verdad: al
 * activar, la zona queda en una cookie de un año y en el almacenamiento del
 * navegador. Lo que la tarjeta promete se compara aqui con lo que de verdad
 * queda guardado.
 *
 * Aqui corren de verdad la tarjeta, useGeolocation, location-storage y
 * SessionDataProvider. De mentira son React (hooks que si corren los efectos),
 * el navegador (cookies, ventana, GPS) y el router.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";

type Tarjeta = typeof import("./activate-location-card");
type Proveedor = typeof import("../layout/session-data-provider");
type Efecto = () => void | (() => void);

const PUEBLA = { latitude: 19.07238, longitude: -98.22414, accuracy: 30 };
const ZONA_GUARDADA = "vicino_location=19.072,-98.224; vicino_radius=10000";
const Boton = () => null;

/** Un React de mentira por componente montado: estado, refs y efectos que si corren. */
function montaje() {
  const casillas: Array<{ valor: unknown }> = [];
  let turno = 0;
  let efectos: Array<() => void> = [];
  let cambio = false;
  // Como en React, cada hook se reconoce por su orden dentro de la pintada.
  const casilla = (inicial: () => unknown) => (casillas[turno++] ??= { valor: inicial() });
  const useEffect = (efecto: Efecto, deps?: unknown[]) => {
    const guardado = casilla(() => ({})) as { valor: { deps?: unknown[]; limpiar?: ReturnType<Efecto> } };
    const antes = guardado.valor.deps;
    if (antes && deps && deps.every((dep, i) => Object.is(dep, antes[i]))) return;
    efectos.push(() => {
      guardado.valor.limpiar?.();
      guardado.valor = { deps, limpiar: efecto() };
    });
  };
  const react = {
    createContext: () => ({ Provider: "proveedor" }),
    useState: (inicial: unknown) => {
      const guardado = casilla(() => (typeof inicial === "function" ? inicial() : inicial));
      const poner = (valor: unknown) => {
        const nuevo = typeof valor === "function" ? valor(guardado.valor) : valor;
        if (Object.is(nuevo, guardado.valor)) return;
        guardado.valor = nuevo;
        cambio = true;
      };
      return [guardado.valor, poner];
    },
    useRef: (inicial: unknown) => casilla(() => ({ current: inicial })).valor,
    useCallback: (fn: unknown) => fn,
    useMemo: (calcular: () => unknown) => calcular(),
    useContext: () => null,
    useEffect,
    useLayoutEffect: useEffect,
    startTransition: (accion: () => void) => accion(),
  };
  /** Pinta, corre los efectos y repite mientras alguno haya cambiado el estado. */
  const pintar = (componente: (props: Record<string, never>) => unknown) => {
    let arbol: unknown;
    do {
      cambio = false;
      turno = 0;
      arbol = componente({});
      const porCorrer = efectos;
      efectos = [];
      porCorrer.forEach((correr) => correr());
    } while (cambio);
    return arbol;
  };
  return { react, pintar };
}

/** /rankings sin zona: el proveedor de sesion del marketplace y, dentro, la tarjeta de activar ubicacion. */
async function abrirRankings(galletasAlAbrir = "") {
  const galletas = new Map<string, string>();
  const documento = {
    get cookie() {
      return [...galletas].map(([clave, valor]) => `${clave}=${valor}`).join("; ");
    },
    set cookie(texto: string) {
      const [par = ""] = texto.split(";");
      const corte = par.indexOf("=");
      if (/max-age=0\b/.test(texto)) galletas.delete(par.slice(0, corte));
      else galletas.set(par.slice(0, corte), par.slice(corte + 1));
    },
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const guardar = (texto: string) => texto.split("; ").filter(Boolean).forEach((par) => { documento.cookie = par; });
  guardar(galletasAlAbrir);

  const espejo = new Map<string, string>();
  const localStorage = {
    getItem: (clave: string) => espejo.get(clave) ?? null,
    setItem: (clave: string, valor: string) => { espejo.set(clave, valor); },
    removeItem: (clave: string) => { espejo.delete(clave); },
  };
  const window = Object.assign(new EventTarget(), { location: { pathname: "/rankings", search: "?category=c1" } });
  const pedidosDeGps: Array<{ bien: (posicion: object) => void; mal: (error: object) => void }> = [];
  const navigator = { onLine: true, geolocation: { getCurrentPosition: (bien: (posicion: object) => void, mal: (error: object) => void) => { pedidosDeGps.push({ bien, mal }); } } };
  const globales = { window, document: documento, navigator, localStorage };

  /** Las cookies que habria recibido el servidor en cada refresco de la ruta. */
  const refrescos: string[] = [];
  const navegaciones: string[] = [];
  const router = {
    refresh: () => { refrescos.push(documento.cookie); },
    replace: (destino: string) => { navegaciones.push(destino); },
    push: (destino: string) => { navegaciones.push(destino); },
  };
  const parametros = new URLSearchParams("category=c1");
  const navegacion = { usePathname: () => "/rankings", useRouter: () => router, useSearchParams: () => parametros };

  // El proveedor de verdad, el que el layout del marketplace pone alrededor de la pagina.
  const sesion = montaje();
  const { SessionDataProvider } = await cargarReal<Proveedor>("components/layout/session-data-provider.tsx", {
    stubs: {
      react: sesion.react,
      "next/navigation": navegacion,
      "@/lib/supabase/client": { createClient: () => ({ auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }) },
      "@/lib/session-cache": { SessionCache: class { drop() {} refreshActive() {} invalidate() {} clear() {} } },
    },
    aislarEntrada: { reales: [] },
    globales,
  });
  sesion.pintar(() => SessionDataProvider({ userId: "", revision: "", children: null }));

  const tarjeta = montaje();
  const { ActivateLocationCard } = await cargarReal<Tarjeta>("components/rankings/activate-location-card.tsx", {
    stubs: { react: tarjeta.react, "next/navigation": navegacion, "@/components/ui/button": { Button: Boton } },
    globales,
  });
  let arbol = tarjeta.pintar(ActivateLocationCard);
  const repintar = () => { arbol = tarjeta.pintar(ActivateLocationCard); };

  return {
    refrescos,
    navegaciones,
    guardar,
    /** Las clases de la caja de la tarjeta. */
    caja: () => String(buscarElementos(arbol, "section")[0]?.props?.className).split(" "),
    /** Lo que la tarjeta explica encima del boton. */
    explicacion: () => textoDe(buscarElementos(arbol, "p")[0]),
    /** Lo que quedo guardado en el navegador: las cookies y el espejo de la zona en localStorage. */
    guardado: () => ({ cookies: documento.cookie, espejo: espejo.get("vicino_last_location") ?? null }),
    /** Lo que la tarjeta dice debajo del boton. */
    aviso: () => buscarElementos(arbol, "p").map(textoDe).at(-1),
    activar: () => {
      const [boton] = buscarElementos(arbol, Boton);
      assert.equal(textoDe(boton), "Activar ubicación");
      (boton?.props?.onClick as () => void)();
      repintar();
    },
    /** El telefono contesta al pedido de posicion que hizo el toque. */
    gps: (respuesta: { coords: object } | { code: number }) => {
      const pedido = pedidosDeGps.shift();
      assert.ok(pedido, "nadie pidio la posicion");
      if ("coords" in respuesta) pedido.bien(respuesta);
      else pedido.mal(respuesta);
      repintar();
    },
    /** Otra parte de la app (la barra de zona, por ejemplo) guarda una zona y lo avisa. */
    cambioDeZonaAjeno: () => {
      guardar(ZONA_GUARDADA);
      window.dispatchEvent(new CustomEvent("vicino_location_updated", { detail: { lat: 19.072, lng: -98.224, radius: 10000 } }));
      repintar();
    },
  };
}

test("activar la ubicacion vuelve a pintar /rankings una sola vez, con la zona ya guardada y sin ponerla en la URL", async () => {
  const pagina = await abrirRankings();
  pagina.activar();
  assert.deepEqual([pagina.refrescos, pagina.navegaciones], [[], []], "hasta que el telefono contesta no pasa nada");

  pagina.gps({ coords: PUEBLA });
  assert.deepEqual(pagina.navegaciones, [], "la zona no viaja en la URL");
  assert.deepEqual(pagina.refrescos, [ZONA_GUARDADA], "un solo refresco, y el servidor ya recibe la zona en la cookie");
});

test("si la zona ya estaba guardada igual (desde otra pestaña), nadie lo avisa y la tarjeta refresca ella", async () => {
  const pagina = await abrirRankings();
  pagina.guardar(ZONA_GUARDADA);
  pagina.activar();
  pagina.gps({ coords: PUEBLA });
  assert.deepEqual(pagina.navegaciones, []);
  assert.deepEqual(pagina.refrescos, [ZONA_GUARDADA]);
});

test("sin permiso no se refresca nada, y una zona que guarda otra parte de la app tampoco se va a la URL", async () => {
  const pagina = await abrirRankings();
  pagina.activar();
  pagina.gps({ code: 1 });
  // Dice cómo salir de ahí: «Elegir mi zona» está en la misma tarjeta.
  assert.equal(pagina.aviso(), "No tenemos permiso para usar tu ubicación. Actívalo en los ajustes de tu teléfono o elige tu zona a mano.");
  assert.deepEqual([pagina.refrescos, pagina.navegaciones], [[], []]);

  pagina.cambioDeZonaAjeno();
  assert.deepEqual(pagina.navegaciones, []);
  assert.deepEqual(pagina.refrescos, [ZONA_GUARDADA], "refresca el proveedor de sesion, no la tarjeta");
});

test("una tarjeta que se monta con la zona ya guardada no la pone en la URL", async () => {
  const pagina = await abrirRankings(ZONA_GUARDADA);
  assert.deepEqual(pagina.navegaciones, []);
});

test("la tarjeta dice que se guarda la zona aproximada en este dispositivo y que se puede cambiar o quitar, y ya no que no se guarda", async () => {
  const pagina = await abrirRankings();
  const explicacion = pagina.explicacion();
  assert.ok(!explicacion.includes("No guardamos tus coordenadas"), explicacion);
  assert.ok(
    explicacion.includes("Guardamos tu zona aproximada en este dispositivo, no tu ubicación exacta. Puedes cambiarla o quitarla cuando quieras."),
    explicacion,
  );
});

test("lo que la tarjeta promete sobre la ubicacion coincide con lo que queda guardado al activarla", async () => {
  const pagina = await abrirRankings();
  pagina.activar();
  pagina.gps({ coords: PUEBLA });
  const { cookies, espejo } = pagina.guardado();
  assert.equal(cookies, ZONA_GUARDADA, "la zona queda en la cookie");
  assert.ok(espejo, "y en el almacenamiento del navegador");

  const explicacion = pagina.explicacion();
  assert.doesNotMatch(explicacion, /no (guardamos|almacenamos|conservamos)/i, "no puede decir que no se guarda");

  // «Zona aproximada, no tu ubicacion exacta» solo se puede prometer si el
  // navegador no guarda nada mas fino que la cookie (3 decimales, sin la
  // precision del GPS).
  const punto = JSON.parse(espejo) as { lat: number; lng: number; accuracy?: number };
  const guardaElPuntoDelGps = punto.lat !== Number(punto.lat.toFixed(3)) || punto.lng !== Number(punto.lng.toFixed(3)) || punto.accuracy !== undefined;
  const prometeSoloLaZona = /aproximad|ubicación exacta/i.test(explicacion);
  assert.ok(!(guardaElPuntoDelGps && prometeSoloLaZona), `promete solo una zona aproximada y el navegador guarda ${espejo}`);
});

test("la tarjeta no trae margenes: en Solicitudes, que ya pone los suyos, quedaban dobles", async () => {
  const pagina = await abrirRankings();
  assert.deepEqual(pagina.caja().filter((clase) => /(?:^|:)-?m[xytrblse]?-/.test(clase)), []);
});
