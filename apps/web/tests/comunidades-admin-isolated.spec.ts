/**
 * Administrar > Miembros, Moderadores, Invitar y las hojas de un evento con los componentes de verdad, y las acciones
 * de servidor, el almacen de fotos y el mapa sustituidos: sin servidor, sin cuentas y sin .env.
 *
 * Una accion de servidor contesta { data } o { error }, y RECHAZA si la peticion no llega o el servidor cae. Aqui
 * cada llamada se queda esperando hasta que la prueba la contesta (`contestar`), asi que tambien se ve lo que pasa
 * mientras espera.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";
import type { InvitacionFila } from "../components/comunidades/admin/invitacion-fila";
import { siguienteCursorPersona, type CursorPersona } from "../lib/comunidades/cursor-persona";
import type { PuntoDelMapa } from "../lib/comunidades/eventos/formulario-evento";
import type { EventoConFoto } from "../lib/comunidades/eventos/vista-evento";
import type { CursorPadron } from "../lib/comunidades/miembros";
import type { MiembroComunidad, VetadoDeComunidad } from "../lib/comunidades/tipos";

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));

const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const SE_PUEDE_REPETIR = "No sabemos si el cambio se hizo. Inténtalo otra vez; no pasa nada si ya estaba hecho.";
const ENLACE_SIN_CONFIRMAR = "No sabemos si el enlace se creó. Revisa la lista antes de crear otro.";
const LISTA_SIN_CONEXION = "No se pudo cargar la lista. Revisa tu conexión.";
const OTRA_VERSION =
  "VICINO se actualizó y esta página es de la versión anterior. Si escribiste algo, cópialo; luego actualízala e inténtalo de nuevo.";
/** Con el boton para actualizar: dentro de la app esta pantalla no tiene otro. */
const AVISO_DE_OTRA_VERSION: Aviso = { tipo: "error", texto: OTRA_VERSION, boton: "Actualizar" };
/** Lo que contesta la base al sacar a alguien que ya salio (expulsar_miembro_comunidad, P0002). */
const YA_NO_ES_MIEMBRO = "Esa persona no es miembro de la comunidad.";
const SIN_CONFIRMAR = "No se pudo confirmar si se guardó. Revisa la lista de eventos antes de volver a intentarlo.";
/** Vetados por pagina, como en cargarVetados. */
const PAGINA_VETADOS = 50;

type Accion =
  | "cargarVetados"
  | "expulsarMiembro"
  | "quitarVeto"
  | "cargarInvitaciones"
  | "crearInvitacion"
  | "revocarInvitacion"
  | "nombrarModerador"
  | "quitarModerador"
  | "crearEvento"
  | "editarEvento"
  | "cargarAsistentes";

/**
 * "rechaza" = la peticion no llego o el servidor cayo: la promesa de la accion se rompe. "otra version" = la pagina es
 * de un despliegue anterior y Next ya no encuentra la accion.
 */
type Respuesta = { data: unknown } | { error: string } | "rechaza" | "otra version";

interface Aviso {
  tipo: "error" | "success" | "info";
  texto: string;
  /** Lo que dice el boton del aviso, si lleva. */
  boton?: string;
}

interface Llamada {
  accion: Accion;
  args: unknown[];
}

type Ensayo = Window & {
  avisos: Aviso[];
  llamadas: Llamada[];
  contestar: (accion: Accion, respuesta: Respuesta, cual: "primera" | "ultima") => boolean;
  siguienteCuadro: () => Promise<void>;
  montarMiembros: (communityId: string, miembros: readonly MiembroComunidad[], cursor?: CursorPadron) => void;
  /** Miembros y Moderadores con el mismo padron, al que le quedan paginas; `total` = los moderadores que cuenta la base. */
  montarModeradores: (communityId: string, miembros: readonly MiembroComunidad[], total: number) => void;
  montarInvitar: (communityId: string, enlaces: InvitacionFila[]) => void;
  montarEvento: (communityId: string, evento: EventoConFoto | null) => void;
  montarAsistentes: (evento: EventoConFoto) => void;
  /** Lo que paso con el almacen de fotos, en orden. */
  fotos: Array<["sube" | "borra", string]>;
  /** Las veces que el formulario de un evento pidio leer otra vez la lista. */
  listasPedidas: number;
  avisarDelMapa: (...puntos: PuntoDelMapa[]) => Promise<void>;
  quitarUbicacion: () => Promise<void>;
  /** Los onChange distintos que ha recibido el mapa. */
  alCambiarVistos: Set<unknown>;
};

/** Un modulo de acciones: cada llamada se anota y espera su respuesta. */
function moduloDeAcciones(...nombres: Accion[]): string {
  return nombres.map((n) => `export const ${n} = (...args) => window.llamar("${n}", args);`).join("\n");
}

const SUSTITUTOS: Record<string, string> = {
  "next/link": "export default function Link({ prefetch, ...props }) { return <a {...props} />; }",
  "next/image": "export default function Image() { return null; }",
  sonner: `export const toast = {
    error: (texto, opciones) =>
      window.avisos.push({ tipo: "error", texto, ...(opciones?.action && { boton: opciones.action.label }) }),
    success: (texto) => window.avisos.push({ tipo: "success", texto }),
    info: (texto) => window.avisos.push({ tipo: "info", texto }),
  };`,
  "@capacitor/core": 'export const Capacitor = { isNativePlatform: () => false, getPlatform: () => "web" };',
  "@capacitor/browser": "export const Browser = { open: async () => {} };",
  "@/lib/supabase/client": `export const createClient = () => {
    const conteo = { select: () => conteo, eq: () => conteo, is: () => conteo,
      then: (listo) => listo({ count: window.moderadoresEnLaBase, error: null }) };
    const almacen = {
      upload: async (ruta) => { window.fotos.push(["sube", ruta]); return { error: null }; },
    };
    return {
      auth: { getUser: async () => ({ data: { user: { id: "yo" } } }) },
      storage: { from: () => almacen },
      from: () => conteo,
    };
  };`,
  "@/app/(marketplace)/comunidades/actions": moduloDeAcciones("nombrarModerador", "quitarModerador"),
  "@/app/(marketplace)/comunidades/acciones-miembros": moduloDeAcciones("expulsarMiembro", "quitarVeto"),
  "@/app/(marketplace)/comunidades/acciones-invitaciones": moduloDeAcciones(
    "cargarInvitaciones",
    "crearInvitacion",
    "revocarInvitacion",
  ),
  "@/app/(marketplace)/comunidades/acciones-eventos": moduloDeAcciones("crearEvento", "editarEvento"),
  "@/app/(marketplace)/comunidades/acciones-fotos":
    'export const descartarFotos = async (rutas) => { for (const ruta of rutas) window.fotos.push(["borra", ruta]); };',
  // cargarVetados y cargarAsistentes van por su ruta y contestan, o se rompen, igual que una accion.
  "@/lib/net/segundo-plano": "export const enSegundoPlano = (accion) => (...args) => window.llamar(accion, args);",
  "@sentry/nextjs": `
    export const getClient = () => undefined;
    export const captureException = () => {};
    export const captureMessage = () => {};`,
  "@sentry/capacitor": "export {};",
  "@sentry/react": "export {};",
  // El mapa no se pinta: se queda con el primer onChange que recibe, como el de verdad en sus callbacks, y la prueba
  // lo llama (avisarDelMapa).
  "@/components/map/location-picker": `
    import { useState } from "react";
    export default function LocationPicker({ onChange }) {
      const [alCambiar] = useState(() => onChange);
      window.alCambiarLugar = alCambiar;
      window.alCambiarVistos.add(onChange);
      return null;
    }`,
};

const ENTRADA = `
  import { StrictMode } from "react";
  import { createRoot } from "react-dom/client";
  import { PUBLIC_LOCATION_FALLBACK } from "@vicino/shared";
  import { AsistentesSheet } from "./components/comunidades/admin/asistentes-sheet";
  import { InvitarSeccion } from "./components/comunidades/admin/invitar-seccion";
  import { MiembrosSeccion } from "./components/comunidades/admin/miembros-seccion";
  import { ModeradoresPanel } from "./components/comunidades/admin/moderadores-panel";
  import { usePadron } from "./components/comunidades/admin/use-padron";
  import { EventoFormSheet } from "./components/comunidades/eventos/evento-form-sheet";

  // Hasta el siguiente cuadro: lo que el componente hace al recibir algo ya esta pintado, y comprobar que algo NO
  // cambio dice la verdad.
  const siguienteCuadro = () => new Promise((listo) => requestAnimationFrame(() => setTimeout(listo)));
  window.siguienteCuadro = siguienteCuadro;

  // Esta pagina no tiene direccion segura, y sin ella el navegador no da randomUUID.
  crypto.randomUUID ??= () => "foto-nueva";

  window.avisos = [];
  window.llamadas = [];
  window.fotos = [];
  window.listasPedidas = 0;
  const pendientes = [];
  window.llamar = (accion, args) => new Promise((resolver, rechazar) => {
    window.llamadas.push({ accion, args });
    pendientes.push({ accion, resolver, rechazar });
  });
  // false si el componente aun no ha hecho esa llamada.
  window.contestar = (accion, respuesta, cual) => {
    const esa = (p) => p.accion === accion;
    const lugar = cual === "ultima" ? pendientes.findLastIndex(esa) : pendientes.findIndex(esa);
    if (lugar < 0) return false;
    const [llamada] = pendientes.splice(lugar, 1);
    if (respuesta === "rechaza") llamada.rechazar(new TypeError("Failed to fetch"));
    else if (respuesta === "otra version") {
      llamada.rechazar(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" }));
    }
    else llamada.resolver(respuesta);
    return true;
  };

  const raiz = createRoot(document.getElementById("root"));
  function Miembros({ communityId, miembros, cursor }) {
    const padron = usePadron(communityId, { items: miembros, cursor });
    return <MiembrosSeccion communityId={communityId} miRol="owner" miUserId="yo" padron={padron} />;
  }
  window.montarMiembros = (communityId, miembros, cursor = null) =>
    raiz.render(<Miembros communityId={communityId} miembros={miembros} cursor={cursor} />);
  function MiembrosYModeradores({ communityId, miembros }) {
    const padron = usePadron(communityId, { items: miembros, cursor: { joined_at: "2026-12-01", user_id: "ultimo" } });
    return <>
      <MiembrosSeccion communityId={communityId} miRol="owner" miUserId="yo" padron={padron} />
      <ModeradoresPanel communityId={communityId} padron={padron} topeModeradores={2} />
    </>;
  }
  window.montarModeradores = (communityId, miembros, total) => {
    window.moderadoresEnLaBase = total;
    raiz.render(<MiembrosYModeradores communityId={communityId} miembros={miembros} />);
  };
  window.montarAsistentes = (evento) => raiz.render(<AsistentesSheet evento={evento} open onClose={() => {}} />);
  window.montarInvitar = (communityId, items) =>
    raiz.render(<InvitarSeccion communityId={communityId} nombreComunidad="Vecinos" esPrivada iniciales={{ items }} />);

  window.alCambiarVistos = new Set();
  // Avisos del mapa, uno tras otro antes de que React pinte: cada uno trae un punto con su direccion o, con null, la
  // etiqueta generica de cuando no la tiene.
  window.avisarDelMapa = (...puntos) => {
    for (const { lat, lng, direccion } of puntos) {
      window.alCambiarLugar({ lat, lng, address: direccion ?? PUBLIC_LOCATION_FALLBACK });
    }
    return siguienteCuadro();
  };
  window.quitarUbicacion = () => {
    window.alCambiarLugar(null);
    return siguienteCuadro();
  };
  // Con StrictMode, React puede correr dos veces la funcion que calcula el estado (ver "dos avisos seguidos").
  window.montarEvento = (communityId, evento) => raiz.render(
    <StrictMode>
      <EventoFormSheet communityId={communityId} evento={evento} open onClose={() => {}}
        onGuardado={() => { window.listasPedidas += 1; }} />
    </StrictMode>
  );
`;

let script: string;
let fallosDePagina: string[] = [];

// Abrir la pagina y su primer cuadro cuentan dentro de la primera prueba: con la maquina ocupada es lo mas lento.
test.describe.configure({ timeout: 60_000 });

test.beforeAll(async () => {
  // Solo para este paso: empaquetar en frio, con la maquina ocupada, tarda mas que cualquier prueba.
  test.setTimeout(120_000);
  const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as {
    build: (opciones: object) => Promise<{ outputFiles: Array<{ text: string }> }>;
  };
  const { outputFiles } = await esbuild.build({
    stdin: { contents: ENTRADA, resolveDir: web, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env": "{}", "process.env.NODE_ENV": '"development"' },
    plugins: [
      {
        name: "sustitutos",
        setup(build: {
          onResolve: (filtro: object, cb: (args: { path: string }) => object | undefined) => void;
          onLoad: (filtro: object, cb: (args: { path: string }) => object) => void;
        }) {
          build.onResolve({ filter: /.*/ }, ({ path: modulo }) =>
            Object.hasOwn(SUSTITUTOS, modulo) ? { path: modulo, namespace: "sustituto" } : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "sustituto" }, ({ path: modulo }) => ({
            contents: SUSTITUTOS[modulo],
            loader: "jsx",
            resolveDir: web,
          }));
        },
      },
    ],
  });
  const codigo = outputFiles[0]?.text;
  if (!codigo) throw new Error("esbuild no produjo el script de la prueba");
  script = codigo;
});

test.beforeEach(async ({ page }) => {
  fallosDePagina = [];
  page.on("pageerror", (fallo) => fallosDePagina.push(fallo.message));
  await page.route("**/*", (route) => route.abort());
  await page.setContent('<html lang="es"><body><div id="root"></div></body></html>');
  await page.addScriptTag({ content: script });
});

// Una promesa rota que nadie recoge tambien llega aqui.
test.afterEach(() => {
  expect(fallosDePagina).toEqual([]);
});

/**
 * Contesta una llamada pendiente a esa accion, la mas vieja si no se dice otra cosa; si el componente aun no la
 * hizo, la espera. Vuelve cuando lo que hace con la respuesta ya esta pintado.
 */
async function contestar(
  page: Page,
  accion: Accion,
  respuesta: Respuesta,
  cual: "primera" | "ultima" = "primera",
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ([a, r, c]) => (window as unknown as Ensayo).contestar(a, r, c),
          [accion, respuesta, cual] as const,
        ),
      { message: `el componente llama a ${accion}` },
    )
    .toBe(true);
  // Aparte, con el limite de la prueba: recien abierto el navegador, el primer cuadro puede tardar mas que esa espera.
  await page.evaluate(() => (window as unknown as Ensayo).siguienteCuadro());
}

const avisos = (page: Page): Promise<Aviso[]> => page.evaluate(() => (window as unknown as Ensayo).avisos);

const llamadas = (page: Page): Promise<Llamada[]> => page.evaluate(() => (window as unknown as Ensayo).llamadas);

const boton = (donde: Page | Locator, name: string): Locator => donde.getByRole("button", { name, exact: true });

// --- Miembros ------------------------------------------------------------------------------------------------------

const miembro = (nombre: string): MiembroComunidad => ({
  user_id: `m-${nombre}`,
  nombre,
  foto: null,
  role: "member",
  joined_at: "2026-12-01T10:00:00+00:00",
});

/** El vetado n, del mas nuevo al mas viejo, con microsegundos como los da la base. */
const vetado = (n: number): VetadoDeComunidad => ({
  user_id: `v-${n}`,
  nombre: `Vetado ${n}`,
  foto: "",
  vetado_at: `2026-12-10T10:00:00.${String(1000 - n).padStart(6, "0")}+00:00`,
});

const vetados = (desde: number, hasta: number): VetadoDeComunidad[] =>
  Array.from({ length: hasta - desde + 1 }, (_, i) => vetado(desde + i));

/** Lo que contesta cargarVetados con esas filas: hay cursor solo si la pagina va llena. */
const pagina = (items: VetadoDeComunidad[]): { data: { items: VetadoDeComunidad[]; cursor: CursorPersona | null } } => ({
  data: { items, cursor: siguienteCursorPersona(items, PAGINA_VETADOS, (f) => f.vetado_at) },
});

const filasDeVetados = (page: Page): Locator => page.getByRole("button", { name: /^Quitar veto a / });

/** Con Ana y Beto en el padron; con cursor, al padron le quedan mas paginas. */
async function abrirMiembros(page: Page, items: VetadoDeComunidad[], cursor?: CursorPadron): Promise<void> {
  await page.evaluate(
    ([id, miembros, c]) => (window as unknown as Ensayo).montarMiembros(id, miembros, c),
    [COMUNIDAD, [miembro("Ana"), miembro("Beto")], cursor] as const,
  );
  await contestar(page, "cargarVetados", pagina(items));
  await expect(page.getByText("Cargando vetados")).toHaveCount(0);
  await expect(filasDeVetados(page)).toHaveCount(items.length);
}

test("Sacar: si la llamada falla, un aviso, el dialogo sigue abierto y el boton vuelve", async ({ page }) => {
  await abrirMiembros(page, [vetado(1)]);
  await boton(page, "Sacar a Ana").click();
  const dialogo = page.getByRole("dialog", { name: "¿Sacar a Ana?" });
  await boton(dialogo, "Sacar").click();
  await expect(boton(dialogo, "Sacar")).toBeDisabled();

  await contestar(page, "expulsarMiembro", "rechaza");
  await expect(boton(dialogo, "Sacar")).toBeEnabled();
  await expect(boton(dialogo, "Cancelar")).toBeEnabled();

  // No se sabe si salio: los vetados se vuelven a pedir, y aqui dicen que si.
  await contestar(page, "cargarVetados", pagina([{ ...vetado(0), user_id: "m-Ana", nombre: "Ana" }, vetado(1)]));
  await expect(page.getByLabel("Quitar veto a Ana")).toHaveCount(1);
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: SE_PUEDE_REPETIR }]);
  expect(await llamadas(page)).toEqual([
    { accion: "cargarVetados", args: [COMUNIDAD] },
    { accion: "expulsarMiembro", args: [{ communityId: COMUNIDAD, userId: "m-Ana", vetar: true }] },
    { accion: "cargarVetados", args: [COMUNIDAD] },
  ]);

  // Sacarla otra vez da la respuesta del servidor: ya no es miembro, o sea que ya estaba hecho.
  await boton(dialogo, "Sacar").click();
  await contestar(page, "expulsarMiembro", { error: YA_NO_ES_MIEMBRO });
  await expect(dialogo).toHaveCount(0);
  await expect(boton(page, "Sacar a Ana")).toHaveCount(0);
  await expect(boton(page, "Sacar a Beto")).toBeVisible();
  await contestar(page, "cargarVetados", pagina([{ ...vetado(0), user_id: "m-Ana", nombre: "Ana" }, vetado(1)]));
  await expect(boton(page, "Quitar veto a Ana")).toHaveCount(1);
  expect((await avisos(page)).slice(1)).toEqual([
    { tipo: "info", texto: "Ana ya no estaba en la comunidad. Mira en Vetados si el veto quedó puesto." },
  ]);
});

test("Vetados: si la primera lectura sale de una pagina de la version anterior, el motivo trae el boton para actualizarla", async ({
  page,
}) => {
  await page.evaluate((id) => (window as unknown as Ensayo).montarMiembros(id, []), COMUNIDAD);
  await contestar(page, "cargarVetados", "otra version");
  await expect(page.getByText(OTRA_VERSION)).toBeVisible();
  await expect(boton(page, "Actualizar")).toHaveCount(1);
  expect(await avisos(page)).toEqual([]);
});

test("Miembros: desde una pagina de la version anterior, el aviso de cada accion trae el boton para actualizarla", async ({
  page,
}) => {
  await abrirMiembros(page, [vetado(1)]);
  await boton(page, "Quitar veto a Vetado 1").click();
  await contestar(page, "quitarVeto", "otra version");
  await contestar(page, "cargarVetados", "otra version");
  // La lista que habia se queda, con el motivo encima.
  await expect(filasDeVetados(page)).toHaveCount(1);
  await expect(page.getByText(OTRA_VERSION)).toBeVisible();
  await expect(boton(page, "Actualizar")).toHaveCount(1);
  await boton(page, "Sacar a Ana").click();
  await boton(page.getByRole("dialog"), "Sacar").click();
  await contestar(page, "expulsarMiembro", "otra version");
  expect(await avisos(page)).toEqual([AVISO_DE_OTRA_VERSION, AVISO_DE_OTRA_VERSION]);
});

test("Sacar: quien ya salia en la lista de vetados queda una sola vez, con el veto nuevo", async ({ page }) => {
  // La lista se leyo cuando Ana estaba vetada; despues le quitaron el veto y volvio a entrar, asi que la base si la
  // saca y la vuelve a vetar.
  await abrirMiembros(page, [vetado(1), { ...vetado(2), user_id: "m-Ana", nombre: "Ana" }]);
  await boton(page, "Sacar a Ana").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Sacar").click();
  await contestar(page, "expulsarMiembro", { data: { vetado: true } });
  await expect(dialogo).toHaveCount(0);
  await expect(boton(page, "Sacar a Ana")).toHaveCount(0);
  await expect(filasDeVetados(page)).toHaveCount(2);
  await expect(filasDeVetados(page).first()).toHaveAccessibleName("Quitar veto a Ana");
  expect(await avisos(page)).toEqual([{ tipo: "success", texto: "Ana salió y no podrá volver a entrar" }]);
});

test("Sacar: el dialogo no se cierra mientras espera y si despues de una llamada que falla", async ({ page }) => {
  await abrirMiembros(page, []);
  await boton(page, "Sacar a Beto").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Sacar").click();
  await expect(boton(dialogo, "Sacar")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialogo).toBeVisible();

  await contestar(page, "expulsarMiembro", "rechaza");
  await expect(boton(dialogo, "Sacar")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialogo).toHaveCount(0);
  await contestar(page, "cargarVetados", pagina([]));
  await expect(page.getByText("Nadie está vetado.")).toBeVisible();
  await expect(boton(page, "Sacar a Beto")).toBeVisible();
});

test("Quitar veto: si la llamada falla, un aviso, los botones vuelven y la lista se vuelve a pedir", async ({ page }) => {
  await abrirMiembros(page, vetados(1, 2));
  await boton(page, "Quitar veto a Vetado 1").click();
  await expect(boton(page, "Quitar veto a Vetado 1")).toBeDisabled();
  await expect(boton(page, "Quitar veto a Vetado 2")).toBeDisabled();

  await contestar(page, "quitarVeto", "rechaza");
  await expect(boton(page, "Quitar veto a Vetado 1")).toBeEnabled();
  await expect(boton(page, "Quitar veto a Vetado 2")).toBeEnabled();

  // Si se quito: la lista que llega lo dice.
  await contestar(page, "cargarVetados", pagina([vetado(2)]));
  await expect(boton(page, "Quitar veto a Vetado 1")).toHaveCount(0);
  await expect(boton(page, "Quitar veto a Vetado 2")).toBeEnabled();
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: SE_PUEDE_REPETIR }]);
  expect(await llamadas(page)).toEqual([
    { accion: "cargarVetados", args: [COMUNIDAD] },
    { accion: "quitarVeto", args: [{ communityId: COMUNIDAD, userId: "v-1" }] },
    { accion: "cargarVetados", args: [COMUNIDAD] },
  ]);
});

test("Quitar veto: si la lista tampoco llega, la que habia se queda con el motivo encima y no hay otro aviso", async ({
  page,
}) => {
  await abrirMiembros(page, vetados(1, 2));
  await boton(page, "Quitar veto a Vetado 1").click();
  await contestar(page, "quitarVeto", "rechaza");
  await expect(boton(page, "Quitar veto a Vetado 1")).toBeEnabled();
  await contestar(page, "cargarVetados", "rechaza");
  await expect(filasDeVetados(page)).toHaveCount(2);
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: SE_PUEDE_REPETIR }]);

  // Ya con red, el mismo boton lo quita.
  await boton(page, "Quitar veto a Vetado 1").click();
  await contestar(page, "quitarVeto", { data: { vetoQuitado: true } });
  await expect(filasDeVetados(page)).toHaveCount(1);
  expect((await avisos(page)).slice(1)).toEqual([{ tipo: "success", texto: "Vetado 1 ya puede volver a entrar" }]);
});

test("Sacar: si manda a mirar en Vetados y la lista no llega, no dice que nadie esta vetado y se puede volver a pedir", async ({
  page,
}) => {
  await abrirMiembros(page, []);
  await expect(page.getByText("Nadie está vetado.")).toBeVisible();
  await boton(page, "Sacar a Ana").click();
  await boton(page.getByRole("dialog"), "Sacar").click();
  await contestar(page, "expulsarMiembro", { error: YA_NO_ES_MIEMBRO });
  await contestar(page, "cargarVetados", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await expect(page.getByText("Nadie está vetado.")).toHaveCount(0);
  const mirarEnVetados: Aviso = {
    tipo: "info",
    texto: "Ana ya no estaba en la comunidad. Mira en Vetados si el veto quedó puesto.",
  };
  expect(await avisos(page)).toEqual([mirarEnVetados]);

  await boton(page, "Reintentar").click();
  await expect(boton(page, "Reintentar")).toBeDisabled();
  await contestar(page, "cargarVetados", "rechaza");
  await expect(boton(page, "Reintentar")).toBeEnabled();
  expect(await avisos(page)).toEqual([mirarEnVetados, { tipo: "error", texto: LISTA_SIN_CONEXION }]);

  await boton(page, "Reintentar").click();
  await contestar(page, "cargarVetados", pagina([{ ...vetado(1), user_id: "m-Ana", nombre: "Ana" }]));
  await expect(boton(page, "Quitar veto a Ana")).toBeVisible();
  await expect(page.getByText(LISTA_SIN_CONEXION)).toHaveCount(0);
});

test("Moderadores: con paginas sin abrir, sacar a quien modera desde Miembros deja libre su lugar", async ({ page }) => {
  // El tope es 2: Ana y alguien de una pagina que aun no se abre.
  await page.evaluate(
    ([id, miembros]) => (window as unknown as Ensayo).montarModeradores(id, miembros, 2),
    [COMUNIDAD, [{ ...miembro("Ana"), role: "moderator" }, miembro("Beto")]] as const,
  );
  await contestar(page, "cargarVetados", pagina([]));
  const cuenta = (n: number): Locator => page.getByText(`${n}/2 moderadores`);
  await expect(cuenta(2)).toBeVisible();
  await expect(boton(page, "Nombrar")).toBeDisabled();

  const sacar = async (nombre: string): Promise<void> => {
    await boton(page, `Sacar a ${nombre}`).click();
    await boton(page.getByRole("dialog"), "Sacar").click();
    await contestar(page, "expulsarMiembro", { data: { vetado: false } });
  };
  await sacar("Ana");
  await expect(cuenta(1)).toBeVisible();

  // Lo mismo con quien se nombro despues de contar.
  await boton(page, "Nombrar").click();
  await contestar(page, "nombrarModerador", { data: { role: "moderator" } });
  await expect(cuenta(2)).toBeVisible();
  await sacar("Beto");
  await expect(cuenta(1)).toBeVisible();
});

test("Miembros: si al padron y a los vetados les quedan paginas, cada boton se llama distinto", async ({ page }) => {
  await abrirMiembros(page, vetados(1, 50), { joined_at: "2026-12-01T10:00:00+00:00", user_id: "m-Beto" });
  await expect(boton(page, "Cargar más")).toHaveCount(1);
  await expect(boton(page, "Cargar más vetados")).toHaveCount(1);
});

test("Vetados: una pagina pedida antes de releer la lista no se pega a la primera pagina nueva", async ({ page }) => {
  await abrirMiembros(page, vetados(1, 50));
  await boton(page, "Cargar más vetados").click();
  await contestar(page, "cargarVetados", pagina(vetados(51, 100)));
  await expect(filasDeVetados(page)).toHaveCount(100);

  // La tercera pagina queda en camino y, mientras, quitar el veto 3 falla en la red pero si se hizo.
  await boton(page, "Cargar más vetados").click();
  await boton(page, "Quitar veto a Vetado 3").click();
  await contestar(page, "quitarVeto", "rechaza");
  await expect(boton(page, "Quitar veto a Vetado 3")).toBeEnabled();
  await contestar(page, "cargarVetados", pagina(vetados(1, 51).filter((v) => v.user_id !== "v-3")), "ultima");
  await expect(filasDeVetados(page)).toHaveCount(50);

  // La tercera pagina llega tarde: pegada aqui dejaria fuera del 52 al 100, sin boton para pedirlos.
  await contestar(page, "cargarVetados", pagina(vetados(101, 120)));
  await expect(boton(page, "Cargar más vetados")).toBeEnabled();
  await expect(filasDeVetados(page)).toHaveCount(50);

  // Se sigue desde el corte de la lista nueva, sin huecos.
  await boton(page, "Cargar más vetados").click();
  await contestar(page, "cargarVetados", pagina(vetados(52, 101)));
  await expect(filasDeVetados(page)).toHaveCount(100);
  await expect(boton(page, "Quitar veto a Vetado 52")).toBeVisible();
  const { vetado_at: desde, user_id } = vetado(51);
  expect((await llamadas(page)).at(-1)).toEqual({ accion: "cargarVetados", args: [COMUNIDAD, { desde, user_id }] });
});

test("Vetados: si la lista releida tiene el mismo corte, la pagina en camino si entra", async ({ page }) => {
  await abrirMiembros(page, vetados(1, 50));
  await boton(page, "Cargar más vetados").click();
  await boton(page, "Quitar veto a Vetado 3").click();
  await contestar(page, "quitarVeto", "rechaza");
  await contestar(page, "cargarVetados", pagina(vetados(1, 50)), "ultima");
  await contestar(page, "cargarVetados", pagina(vetados(51, 60)));
  await expect(filasDeVetados(page)).toHaveCount(60);
  await expect(boton(page, "Cargar más vetados")).toHaveCount(0);
});

test("Vetados: si dos lecturas de la lista contestan en desorden, vale la ultima que se pidio", async ({ page }) => {
  await abrirMiembros(page, vetados(1, 3));
  await boton(page, "Quitar veto a Vetado 1").click();
  await contestar(page, "quitarVeto", "rechaza");
  await boton(page, "Quitar veto a Vetado 2").click();
  await contestar(page, "quitarVeto", "rechaza");
  // La segunda ya no trae al 1 ni al 2; la primera, mas vieja, todavia trae al 2.
  await contestar(page, "cargarVetados", pagina([vetado(3)]), "ultima");
  await expect(filasDeVetados(page)).toHaveCount(1);
  await contestar(page, "cargarVetados", pagina(vetados(2, 3)));
  await expect(filasDeVetados(page)).toHaveCount(1);
});

test("Miembros: con una respuesta normal, con error o sin el, los vetados no se vuelven a pedir", async ({ page }) => {
  await abrirMiembros(page, [vetado(1)]);
  await boton(page, "Sacar a Ana").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Sacar").click();
  await contestar(page, "expulsarMiembro", { error: "Vas muy rápido." });
  await expect(boton(dialogo, "Sacar")).toBeEnabled();

  await boton(dialogo, "Sacar").click();
  await contestar(page, "expulsarMiembro", { data: { vetado: true } });
  await expect(dialogo).toHaveCount(0);
  await expect(filasDeVetados(page)).toHaveCount(2);
  await expect(filasDeVetados(page).first()).toHaveAccessibleName("Quitar veto a Ana");

  await boton(page, "Quitar veto a Ana").click();
  await contestar(page, "quitarVeto", { error: "Vas muy rápido." });
  await expect(boton(page, "Quitar veto a Ana")).toBeEnabled();
  await boton(page, "Quitar veto a Ana").click();
  await contestar(page, "quitarVeto", { data: { vetoQuitado: true } });
  await expect(filasDeVetados(page)).toHaveCount(1);

  expect(await avisos(page)).toEqual([
    { tipo: "error", texto: "Vas muy rápido." },
    { tipo: "success", texto: "Ana salió y no podrá volver a entrar" },
    { tipo: "error", texto: "Vas muy rápido." },
    { tipo: "success", texto: "Ana ya puede volver a entrar" },
  ]);
  expect((await llamadas(page)).filter((l) => l.accion === "cargarVetados")).toHaveLength(1);
});

test("Vetados: si la primera lectura falla, el motivo; y la de otra comunidad que llega tarde no se pinta", async ({
  page,
}) => {
  const montar = async (id: string): Promise<void> => {
    await page.evaluate((c) => (window as unknown as Ensayo).montarMiembros(c, []), id);
    // Hasta que pida lo suyo: si no, en una maquina lenta se contesta a la comunidad de antes.
    await expect.poll(async () => (await llamadas(page)).at(-1)?.args[0]).toBe(id);
  };
  await montar(COMUNIDAD);
  await contestar(page, "cargarVetados", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();

  await montar("comunidad-2");
  await montar("comunidad-3");
  await contestar(page, "cargarVetados", pagina([vetado(3)]), "ultima");
  await expect(boton(page, "Quitar veto a Vetado 3")).toBeVisible();
  await contestar(page, "cargarVetados", pagina([vetado(2)]));
  await expect(filasDeVetados(page)).toHaveCount(1);
  await expect(boton(page, "Quitar veto a Vetado 3")).toBeVisible();
  expect(await avisos(page)).toEqual([]);
});

// --- Invitar -------------------------------------------------------------------------------------------------------

const enlace = (n: number, cambios: Partial<InvitacionFila> = {}): InvitacionFila => ({
  invite_id: `i-${n}`,
  token: String(n).repeat(64),
  expira_at: "2099-01-01T06:00:00+00:00",
  max_usos: null,
  usos: 0,
  entra_directo: true,
  revocada_at: null,
  ...cambios,
});

const tope = (page: Page): Locator => page.getByLabel("Tope de usos (opcional)");

const filasDeEnlaces = (page: Page): Locator => page.getByRole("listitem");

async function abrirInvitar(page: Page, enlaces: InvitacionFila[]): Promise<void> {
  await page.evaluate(
    ([id, items]) => (window as unknown as Ensayo).montarInvitar(id, items),
    [COMUNIDAD, enlaces] as const,
  );
  await expect(filasDeEnlaces(page)).toHaveCount(enlaces.length);
}

test("Crear enlace: si la llamada falla, un aviso, el boton vuelve y la lista se vuelve a pedir", async ({ page }) => {
  await abrirInvitar(page, [enlace(1)]);
  await tope(page).fill("25");
  await boton(page, "Crear enlace").click();
  await expect(boton(page, "Crear enlace")).toBeDisabled();

  await contestar(page, "crearInvitacion", "rechaza");
  await expect(boton(page, "Crear enlace")).toBeEnabled();
  // Lo escrito se queda: no se sabe si el enlace se creo, y la lista lo dice.
  await contestar(page, "cargarInvitaciones", { data: [enlace(1), enlace(2)] });
  await expect(filasDeEnlaces(page)).toHaveCount(2);
  await expect(tope(page)).toHaveValue("25");
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: ENLACE_SIN_CONFIRMAR }]);
  expect(await llamadas(page)).toEqual([
    {
      accion: "crearInvitacion",
      args: [{ communityId: COMUNIDAD, dias: 30, maxUsos: 25, entraDirecto: true }],
    },
    { accion: "cargarInvitaciones", args: [COMUNIDAD] },
  ]);
});

test("Invitar: desde una pagina de la version anterior, el aviso y la lista traen el boton para actualizarla", async ({
  page,
}) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", "otra version");
  await contestar(page, "cargarInvitaciones", "otra version");
  await expect(page.getByText(OTRA_VERSION)).toBeVisible();
  await expect(page.getByText(LISTA_SIN_CONEXION)).toHaveCount(0);
  await expect(boton(page, "Actualizar")).toHaveCount(1);
  await expect(filasDeEnlaces(page)).toHaveCount(1);
  expect(await avisos(page)).toEqual([AVISO_DE_OTRA_VERSION]);
});

test("QR de una invitacion: la imagen y su descarga van en un bloque aparte", async ({ page }) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "QR").click();
  const bloque = page.locator("[data-sentry-block]");
  await expect(bloque.getByRole("img", { name: "Código QR de la invitación" })).toBeVisible();
  await expect(bloque.getByRole("link", { name: "Descargar QR" })).toBeVisible();
  // Fuera del bloque no queda ninguna copia de la imagen.
  await expect(page.locator('[href^="data:"], [src^="data:"]')).toHaveCount(2);
});

test("Crear enlace: si ni la creacion ni la lista llegan, un solo aviso y el boton sirve otra vez", async ({ page }) => {
  await abrirInvitar(page, [enlace(1)]);
  await tope(page).fill("25");
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", "rechaza");
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await expect(filasDeEnlaces(page)).toHaveCount(1);
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: ENLACE_SIN_CONFIRMAR }]);

  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { data: { inviteId: "i-2" } });
  await contestar(page, "cargarInvitaciones", { data: [enlace(2), enlace(1)] });
  await expect(filasDeEnlaces(page)).toHaveCount(2);
  await expect(page.getByText(LISTA_SIN_CONEXION)).toHaveCount(0);
  await expect(tope(page)).toHaveValue("");
  expect((await avisos(page)).slice(1)).toEqual([{ tipo: "success", texto: "Enlace creado" }]);
});

test("Crear enlace: si se creo y solo falla la lista, un aviso del fallo y Reintentar la vuelve a pedir", async ({
  page,
}) => {
  await abrirInvitar(page, [enlace(1)]);
  await tope(page).fill("25");
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { data: { inviteId: "i-2" } });
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(boton(page, "Crear enlace")).toBeEnabled();
  await expect(tope(page)).toHaveValue("");
  const alCrear: Aviso[] = [
    { tipo: "error", texto: LISTA_SIN_CONEXION },
    { tipo: "success", texto: "Enlace creado" },
  ];
  expect(await avisos(page)).toEqual(alCrear);
  // La lista que habia se queda, con el motivo encima.
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await expect(filasDeEnlaces(page)).toHaveCount(1);

  await boton(page, "Reintentar").click();
  await expect(boton(page, "Reintentar")).toBeDisabled();
  await contestar(page, "cargarInvitaciones", { data: [enlace(2), enlace(1)] });
  await expect(filasDeEnlaces(page)).toHaveCount(2);
  await expect(page.getByText(LISTA_SIN_CONEXION)).toHaveCount(0);
  await expect(boton(page, "Reintentar")).toHaveCount(0);
  expect(await avisos(page)).toEqual(alCrear);
});

test("Reintentar: si la lista vuelve a fallar, el motivo de ahora, un aviso mas y el boton sirve otra vez", async ({
  page,
}) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { data: { inviteId: "i-2" } });
  await contestar(page, "cargarInvitaciones", { error: "Demasiadas consultas." });
  await expect(page.getByText("Demasiadas consultas.")).toBeVisible();

  await boton(page, "Reintentar").click();
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await expect(page.getByText("Demasiadas consultas.")).toHaveCount(0);
  await expect(filasDeEnlaces(page)).toHaveCount(1);
  await expect(boton(page, "Reintentar")).toBeEnabled();
  expect(await avisos(page)).toEqual([
    { tipo: "error", texto: "Demasiadas consultas." },
    { tipo: "success", texto: "Enlace creado" },
    { tipo: "error", texto: LISTA_SIN_CONEXION },
  ]);
});

test("Revocar: si la llamada falla, un aviso, el dialogo sigue abierto y la lista se vuelve a pedir", async ({ page }) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "Revocar").click();
  const dialogo = page.getByRole("dialog", { name: "Revocar enlace" });
  await boton(dialogo, "Revocar").click();
  await expect(boton(dialogo, "Revocar")).toBeDisabled();

  await contestar(page, "revocarInvitacion", "rechaza");
  await expect(boton(dialogo, "Revocar")).toBeEnabled();
  await expect(boton(dialogo, "Cancelar")).toBeEnabled();
  await contestar(page, "cargarInvitaciones", { data: [enlace(1, { revocada_at: "2026-12-21T10:00:00+00:00" })] });
  await expect(page.getByText("Revocado")).toBeVisible();
  await expect(dialogo).toBeVisible();
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: SE_PUEDE_REPETIR }]);
  expect(await llamadas(page)).toEqual([
    { accion: "revocarInvitacion", args: ["i-1"] },
    { accion: "cargarInvitaciones", args: [COMUNIDAD] },
  ]);

  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", { data: { revocada: true } });
  await expect(dialogo).toHaveCount(0);
  expect((await avisos(page)).slice(1)).toEqual([{ tipo: "success", texto: "Enlace revocado" }]);
});

test("Revocar: si la lista tampoco llega, la que habia se queda y no hay otro aviso", async ({ page }) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "Revocar").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", "rechaza");
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await expect(boton(dialogo, "Revocar")).toBeEnabled();
  expect(await avisos(page)).toEqual([{ tipo: "error", texto: SE_PUEDE_REPETIR }]);
  await page.keyboard.press("Escape");
  await expect(dialogo).toHaveCount(0);
  await expect(page.getByText("Activo")).toBeVisible();
});

test("Revocar: si sale bien y habia un motivo encima de la lista, se vuelve a pedir y el motivo se va", async ({
  page,
}) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "Revocar").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", "rechaza");
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();

  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", { data: { revocada: true } });
  await expect(dialogo).toHaveCount(0);
  await expect(page.getByText("Revocado")).toBeVisible();
  // Ya se esta pidiendo.
  await expect(boton(page, "Reintentar")).toBeDisabled();
  await contestar(page, "cargarInvitaciones", {
    data: [enlace(2), enlace(1, { revocada_at: "2026-12-21T10:00:00+00:00" })],
  });
  await expect(filasDeEnlaces(page)).toHaveCount(2);
  await expect(page.getByText(LISTA_SIN_CONEXION)).toHaveCount(0);
  expect(await avisos(page)).toEqual([
    { tipo: "error", texto: SE_PUEDE_REPETIR },
    { tipo: "success", texto: "Enlace revocado" },
  ]);
});

test("Revocar: cuenta el motivo que hay cuando sale bien, aunque no estuviera al pulsar el boton", async ({ page }) => {
  await abrirInvitar(page, [enlace(1)]);
  await boton(page, "Revocar").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", "rechaza");
  // Se pulsa otra vez con la lista todavia en camino, y la lista falla antes de que conteste.
  await boton(dialogo, "Revocar").click();
  await contestar(page, "cargarInvitaciones", "rechaza");
  await contestar(page, "revocarInvitacion", { data: { revocada: true } });
  await expect(dialogo).toHaveCount(0);

  // Si la lista falla otra vez, el motivo se queda, con su aviso: el de la revocacion dice que salio bien.
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await expect(page.getByText("Revocado")).toBeVisible();
  await expect(boton(page, "Reintentar")).toBeEnabled();
  expect(await avisos(page)).toEqual([
    { tipo: "error", texto: SE_PUEDE_REPETIR },
    { tipo: "success", texto: "Enlace revocado" },
    { tipo: "error", texto: LISTA_SIN_CONEXION },
  ]);
});

test("Invitar: si dos recargas contestan en desorden, vale la ultima que se pidio", async ({ page }) => {
  await abrirInvitar(page, []);
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", "rechaza");
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { data: { inviteId: "i-2" } });
  await contestar(page, "cargarInvitaciones", { data: [enlace(2), enlace(1)] }, "ultima");
  await expect(filasDeEnlaces(page)).toHaveCount(2);
  // La primera recarga se pidio antes de crear el segundo, y falla tarde: ni la lista ni un motivo.
  await contestar(page, "cargarInvitaciones", "rechaza");
  await expect(filasDeEnlaces(page)).toHaveCount(2);
  await expect(page.getByText(LISTA_SIN_CONEXION)).toHaveCount(0);
  expect(await avisos(page)).toEqual([
    { tipo: "error", texto: ENLACE_SIN_CONFIRMAR },
    { tipo: "success", texto: "Enlace creado" },
  ]);
});

test("Invitar: con una respuesta normal, con error o sin el, la lista solo se pide tras crear", async ({ page }) => {
  await abrirInvitar(page, []);
  await tope(page).fill("25");
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { error: "Vas muy rápido." });
  await expect(boton(page, "Crear enlace")).toBeEnabled();
  await expect(tope(page)).toHaveValue("25");

  // Se crea, y la lista contesta con un error suyo: los dos avisos.
  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { data: { inviteId: "i-1" } });
  await expect(boton(page, "Crear enlace")).toBeDisabled();
  await contestar(page, "cargarInvitaciones", { error: "Demasiadas consultas." });
  await expect(page.getByText("Demasiadas consultas.")).toBeVisible();
  await expect(tope(page)).toHaveValue("");

  await boton(page, "Crear enlace").click();
  await contestar(page, "crearInvitacion", { data: { inviteId: "i-2" } });
  await contestar(page, "cargarInvitaciones", { data: [enlace(2)] });
  await expect(filasDeEnlaces(page)).toHaveCount(1);
  await expect(page.getByText("Demasiadas consultas.")).toHaveCount(0);

  await boton(page, "Revocar").click();
  const dialogo = page.getByRole("dialog");
  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", { error: "Vas muy rápido." });
  await expect(boton(dialogo, "Revocar")).toBeEnabled();
  await boton(dialogo, "Revocar").click();
  await contestar(page, "revocarInvitacion", { data: { revocada: true } });
  await expect(dialogo).toHaveCount(0);
  await expect(page.getByText("Revocado")).toBeVisible();

  expect(await avisos(page)).toEqual([
    { tipo: "error", texto: "Vas muy rápido." },
    { tipo: "error", texto: "Demasiadas consultas." },
    { tipo: "success", texto: "Enlace creado" },
    { tipo: "success", texto: "Enlace creado" },
    { tipo: "error", texto: "Vas muy rápido." },
    { tipo: "success", texto: "Enlace revocado" },
  ]);
  expect((await llamadas(page)).filter((l) => l.accion === "cargarInvitaciones")).toHaveLength(2);
});

// --- Asistentes de un evento ---------------------------------------------------------------------------------------

test("Asistentes: si una pagina no llega, el motivo; y si es de otra version, con el boton para actualizarla", async ({
  page,
}) => {
  await page.evaluate((e) => (window as unknown as Ensayo).montarAsistentes(e), EVENTO_GUARDADO);
  await contestar(page, "cargarAsistentes", "rechaza");
  await expect(page.getByText(LISTA_SIN_CONEXION)).toBeVisible();
  await boton(page, "Reintentar").click();
  await contestar(page, "cargarAsistentes", "otra version");
  await expect(page.getByText(OTRA_VERSION)).toBeVisible();
  await expect(boton(page, "Actualizar")).toHaveCount(1);
  expect(await avisos(page)).toEqual([]);

  await boton(page, "Reintentar").click();
  await contestar(page, "cargarAsistentes", {
    data: { items: [{ user_id: "m-Ana", nombre: "Ana", foto: null }], cursor: { desde: "2026-12-20", user_id: "m-Ana" } },
  });
  await boton(page, "Cargar más").click();
  await contestar(page, "cargarAsistentes", "otra version");
  await expect(page.getByText("Ana", { exact: true })).toBeVisible();
  expect(await avisos(page)).toEqual([AVISO_DE_OTRA_VERSION]);
});

// --- Evento: guardar -----------------------------------------------------------------------------------------------

/** Una foto de un punto. */
const FOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

for (const [caso, respuesta, motivo, conLaFoto, listasPedidas] of [
  ["si se corta, no se sabe si se guardo: la foto se queda", "rechaza", SIN_CONFIRMAR, ["sube"], 1],
  ["desde una pagina de la version anterior no se guardo: la foto se borra", "otra version", OTRA_VERSION, ["sube", "borra"], 0],
] as const) {
  test(`Evento: ${caso}, y lo escrito sigue ahi`, async ({ page }) => {
    await abrirEvento(page, { ...EVENTO_GUARDADO, id: "00000000-0000-4000-8000-000000000002" });
    await page.getByLabel("Título").fill("Bazar de enero");
    await page.locator('input[type="file"]').setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: FOTO });
    await boton(page, "Guardar cambios").click();
    await contestar(page, "editarEvento", respuesta);

    await expect(page.getByRole("alert")).toHaveText(motivo);
    await expect(boton(page, "Actualizar")).toHaveCount(respuesta === "otra version" ? 1 : 0);
    await expect(boton(page, "Guardar cambios")).toBeEnabled();
    await expect(page.getByLabel("Título")).toHaveValue("Bazar de enero");
    // Dice que paso con el evento: no se quita por seguir escribiendo.
    await page.getByLabel("Título").fill("Bazar de febrero");
    await expect(page.getByRole("alert")).toHaveText(motivo);
    const [fotos, pedidas] = await page.evaluate(() => {
      const ensayo = window as unknown as Ensayo;
      return [ensayo.fotos, ensayo.listasPedidas] as const;
    });
    expect(fotos.map(([que]) => que)).toEqual(conLaFoto);
    expect(new Set(fotos.map(([, ruta]) => ruta)).size).toBe(1);
    expect(pedidas).toBe(listasPedidas);
  });
}

// --- Evento: la direccion y el punto del mapa ----------------------------------------------------------------------

const DEL_MAPA = "Av. Reforma 2, Puebla";
const OTRA_DEL_MAPA = "Calle 5 de Mayo 10, Puebla";
const A_MANO = "Frente al kiosco, puerta 3";

// Tres puntos distintos.
const PARQUE = { lat: 19.05, lng: -98.21 };
const MERCADO = { lat: 19.06, lng: -98.22 };
const PLAZA = { lat: 19.07, lng: -98.23 };

const EVENTO_GUARDADO: EventoConFoto = {
  id: "e-1",
  community_id: COMUNIDAD,
  titulo: "Bazar de diciembre",
  descripcion: "",
  inicia_at: "2099-12-25T01:30:00.123456+00:00",
  termina_at: null,
  lugar_nombre: "Parque Juarez",
  lugar_direccion: "Av. Juarez 1, Puebla",
  lugar_lat: 19.04,
  lugar_lng: -98.2,
  foto_path: null,
  cupo: null,
  asistentes_count: 0,
  yo_asisto: false,
  cancelado_at: null,
  post_id: null,
};

const direccion = (page: Page): Locator => page.getByLabel("Dirección (opcional)");

/**
 * Un aviso del mapa. Al mover el punto avisa sin direccion (null) y, si la encuentra, avisa otra vez del mismo punto ya
 * con ella; lo que se elige en el buscador la trae desde el primer aviso.
 */
const en = (punto: { lat: number; lng: number }, suDireccion: string | null): PuntoDelMapa => ({
  ...punto,
  direccion: suDireccion,
});

/** Si son varios avisos, van en el mismo lote. */
const avisaElMapa = (page: Page, ...puntos: PuntoDelMapa[]): Promise<void> =>
  page.evaluate((avisosDelMapa) => (window as unknown as Ensayo).avisarDelMapa(...avisosDelMapa), puntos);

const quitarUbicacion = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as Ensayo).quitarUbicacion());

async function abrirEvento(page: Page, evento: EventoConFoto | null): Promise<void> {
  await page.evaluate(([id, e]) => (window as unknown as Ensayo).montarEvento(id, e), [COMUNIDAD, evento] as const);
  await expect(direccion(page)).toHaveValue(evento?.lugar_direccion ?? "");
}

test("Evento: la direccion que puso el mapa se vacia con el punto nuevo, y vuelve si el mapa la encuentra", async ({
  page,
}) => {
  await abrirEvento(page, null);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
  await avisaElMapa(page, en(MERCADO, null));
  await expect(direccion(page)).toHaveValue("");
  await avisaElMapa(page, en(PLAZA, null));
  await expect(direccion(page)).toHaveValue("");
  await avisaElMapa(page, en(PLAZA, OTRA_DEL_MAPA));
  await expect(direccion(page)).toHaveValue(OTRA_DEL_MAPA);
  // El mapa guarda el onChange: es siempre el mismo.
  expect(await page.evaluate(() => (window as unknown as Ensayo).alCambiarVistos.size)).toBe(1);
});

test("Evento: con dos avisos seguidos del mapa queda lo mismo que con uno tras otro", async ({ page }) => {
  await abrirEvento(page, null);
  // En el mismo lote React corre dos veces la funcion que calcula los valores: la segunda vez tiene que saber todavia
  // que esa direccion la puso el mapa.
  await avisaElMapa(page, en(PARQUE, DEL_MAPA), en(MERCADO, null));
  await expect(direccion(page)).toHaveValue("");
  await avisaElMapa(page, en(PARQUE, DEL_MAPA), en(MERCADO, null), en(MERCADO, OTRA_DEL_MAPA));
  await expect(direccion(page)).toHaveValue(OTRA_DEL_MAPA);
});

test("Evento: lo escrito o corregido a mano se queda si el mapa no da direccion", async ({ page }) => {
  await abrirEvento(page, null);
  await direccion(page).fill("Frente al kiosco");
  await avisaElMapa(page, en(PARQUE, null));
  await expect(direccion(page)).toHaveValue("Frente al kiosco");
  // Se escribio antes de mover el punto: la que el mapa encuentra despues si la reemplaza.
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
  await direccion(page).fill(`${DEL_MAPA}, local 3`);
  await avisaElMapa(page, en(MERCADO, null));
  await expect(direccion(page)).toHaveValue(`${DEL_MAPA}, local 3`);
  // Escrita a mano despues, aunque sea igual a la que dio el mapa para otro punto.
  await direccion(page).fill(DEL_MAPA);
  await avisaElMapa(page, en(PLAZA, null));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
});

test("Evento: lo que se escribe despues de mover el punto no lo reemplaza la direccion que llega tarde", async ({
  page,
}) => {
  await abrirEvento(page, null);
  await avisaElMapa(page, en(PARQUE, null));
  await direccion(page).fill(A_MANO);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(A_MANO);
  // Cuenta como escrito a mano: otro punto sin direccion no lo vacia.
  await avisaElMapa(page, en(MERCADO, null));
  await expect(direccion(page)).toHaveValue(A_MANO);
  // En ese punto todavia no se ha escrito nada: la que llega tarde si entra.
  await avisaElMapa(page, en(MERCADO, OTRA_DEL_MAPA));
  await expect(direccion(page)).toHaveValue(OTRA_DEL_MAPA);
});

test("Evento: lo escrito a mano no pasa a ser del mapa porque el mapa encuentre despues lo mismo", async ({ page }) => {
  await abrirEvento(page, null);
  await avisaElMapa(page, en(PARQUE, null));
  await direccion(page).fill(DEL_MAPA);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await avisaElMapa(page, en(MERCADO, null));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
});

test("Evento: elegir otra vez el mismo lugar trae de vuelta la direccion del mapa", async ({ page }) => {
  await abrirEvento(page, null);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await direccion(page).fill(A_MANO);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
  // Con "Usar mi ubicacion" el mapa avisa primero sin direccion.
  await direccion(page).fill(A_MANO);
  await avisaElMapa(page, en(PARQUE, null));
  await expect(direccion(page)).toHaveValue(A_MANO);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
});

test("Evento: lo escrito antes de elegir un lugar lo reemplaza la direccion de ese lugar", async ({ page }) => {
  await abrirEvento(page, EVENTO_GUARDADO);
  await direccion(page).fill(A_MANO);
  // El punto con que se guardo el evento no llego del mapa: elegirlo es elegir uno nuevo.
  await avisaElMapa(page, en({ lat: 19.04, lng: -98.2 }, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
  await direccion(page).fill(A_MANO);
  await avisaElMapa(page, en(MERCADO, OTRA_DEL_MAPA));
  await expect(direccion(page)).toHaveValue(OTRA_DEL_MAPA);
});

test("Evento: al editar, la direccion guardada solo la cambia otra del mapa", async ({ page }) => {
  await abrirEvento(page, EVENTO_GUARDADO);
  await avisaElMapa(page, en(PARQUE, null));
  await expect(direccion(page)).toHaveValue("Av. Juarez 1, Puebla");
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
  await avisaElMapa(page, en(MERCADO, null));
  await expect(direccion(page)).toHaveValue("");
});

test("Evento: Quitar ubicacion deja la direccion en el campo y olvida el punto", async ({ page }) => {
  await abrirEvento(page, null);
  await avisaElMapa(page, en(PARQUE, DEL_MAPA));
  await quitarUbicacion(page);
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
  // Sigue siendo la que puso el mapa: un punto nuevo sin direccion la vacia.
  await avisaElMapa(page, en(MERCADO, null));
  await expect(direccion(page)).toHaveValue("");

  // Lo escrito tambien se queda; pero elegir otra vez ese punto ya es elegir uno nuevo.
  await direccion(page).fill(A_MANO);
  await quitarUbicacion(page);
  await expect(direccion(page)).toHaveValue(A_MANO);
  await avisaElMapa(page, en(MERCADO, DEL_MAPA));
  await expect(direccion(page)).toHaveValue(DEL_MAPA);
});
