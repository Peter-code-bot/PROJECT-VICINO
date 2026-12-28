/**
 * «Números» de Administrar se vuelve a leer cuando algo de la misma pantalla
 * cambia lo que cuenta: sacar o aceptar a alguien, crear o cancelar un evento.
 * Cada seccion se monta con las props que le da el panel de verdad, asi que
 * tambien se rompe si el panel deja de pasarles la señal.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import {
  ACCIONES_EVENTOS,
  ACCIONES_MIEMBROS,
  COMUNIDAD,
  cortada,
  pantalla,
  reposo,
} from "../../../lib/pruebas/pantalla-de-comunidad";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type PropsDeSeccion = Record<string, unknown>;
interface Elemento {
  type: { name?: string } | string;
  props: PropsDeSeccion & { children?: unknown };
}

function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const elemento = nodo as Elemento;
  return [elemento, ...elementos(elemento.props.children)];
}

/** Las props que el panel le da ahora mismo a una de sus secciones. */
function propsDe(arbol: unknown, seccion: string): PropsDeSeccion {
  const hallada = elementos(arbol).find((e) => typeof e.type === "function" && e.type.name === `Vacio(${seccion})`);
  assert.ok(hallada, `el panel ya no pinta ${seccion}`);
  return hallada.props;
}

const ANA = { user_id: "ana", nombre: "Ana", foto: "", role: "member", joined_at: "2026-12-01T08:00:00Z" };
const SOLICITUD = { id: "s1", user_id: "eva", user_nombre: "Eva", user_foto: "", mensaje: null, created_at: "2026-12-22T08:00:00Z" };
const EVENTO = {
  id: "e1",
  titulo: "Café",
  inicia_at: "2099-12-25T01:30:00Z",
  termina_at: null,
  cancelado_at: null,
  cupo: null,
  asistentes_count: 0,
};

const abrirPanel = () =>
  pantalla(
    "admin/admin-panel.tsx",
    "AdminPanel",
    {
      detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion: "", mi_rol: "owner", es_privada: true },
      centro: null,
      solicitudes: { items: [SOLICITUD], cursor: null },
      miembros: { items: [], cursor: null },
      miUserId: "yo",
      topeModeradores: 5,
      invitaciones: { items: [] },
      eventos: { items: [EVENTO] },
    },
    {},
    {
      stubs: {
        "./use-padron": {
          usePadron: () => ({ miembros: [ANA], hayMas: false, cargandoMas: false, cargarMas: async () => {}, quitar() {} }),
        },
      },
    },
  );

const conMiembros = (n: number) => ({
  data: { miembros_activos: n, altas_7d: 0, altas_30d: 0, altas_por_enlace: 0, eventos_proximos: 0, ultimos_eventos: [] },
});
const FALLO = "No se pudieron leer los números ahora mismo.";

/** «Números» con las props que diga `props` en cada pintada; cada lectura espera a que la prueba la conteste. */
async function abrirNumeros(props: () => PropsDeSeccion) {
  const pintor = pintorDeCliente();
  const lecturas: Array<(respuesta: unknown) => void> = [];
  const { NumerosSeccion } = await cargarReal<{ NumerosSeccion: (p: unknown) => unknown }>(
    "components/comunidades/admin/numeros-seccion.tsx",
    {
      aislarEntrada: { reales: ["@/lib/sin-lanzar"] },
      stubs: {
        react: {
          ...pintor.react,
          // Como en React: al montar y al cambiar lo que mira, limpiando antes lo anterior.
          useEffect: (efecto: () => unknown, deps: unknown[]) => {
            const previo = (pintor.react.useRef as (v: null) => { current: { deps: unknown[]; limpiar: unknown } | null })(null);
            if (previo.current && deps.every((d, i) => Object.is(d, previo.current?.deps[i]))) return;
            if (typeof previo.current?.limpiar === "function") previo.current.limpiar();
            previo.current = { deps, limpiar: efecto() };
          },
        },
        "@/lib/net/segundo-plano": { enSegundoPlano: () => () => new Promise((listo) => lecturas.push(listo)) },
      },
    },
  );
  const seccion = pintor.montar(() => NumerosSeccion(props()), {});
  seccion.arbol();
  return {
    lecturas,
    pintar: () => void seccion.arbol(),
    contestar: async (cual: number, respuesta: unknown) => {
      lecturas[cual]?.(respuesta);
      await reposo();
    },
    texto: () => textoDe(seccion.arbol()),
    /** El primer recuadro: «Miembros activos». */
    miembros: () => elementos(seccion.arbol()).find((e) => e.props.etiqueta === "Miembros activos")?.props.valor,
  };
}

type Panel = Awaited<ReturnType<typeof abrirPanel>>;

/** Hace algo en una seccion del panel y dice cuantas veces se han leido los numeros. */
async function lecturasTras(hacer: (panel: Panel) => Promise<void>): Promise<number> {
  const panel = await abrirPanel();
  const numeros = await abrirNumeros(() => propsDe(panel.arbol(), "NumerosSeccion"));
  await numeros.contestar(0, conMiembros(8));
  assert.equal(numeros.lecturas.length, 1, "sin cambios no se vuelve a leer");
  await hacer(panel);
  await reposo();
  numeros.pintar();
  return numeros.lecturas.length;
}

async function sacarAAna(panel: Panel, expulsarMiembro: () => Promise<unknown>) {
  const seccion = await pantalla("admin/miembros-seccion.tsx", "MiembrosSeccion", propsDe(panel.arbol(), "MiembrosSeccion"), {}, {
    stubs: { [ACCIONES_MIEMBROS]: { cargarVetados: async () => ({ data: { items: [], cursor: null } }), expulsarMiembro } },
  });
  await seccion.tocar("Sacar a Ana");
  seccion.uno("children", "Sacar").onClick?.();
}

async function responderAEva(panel: Panel, boton: string, resolverSolicitud: () => Promise<unknown>) {
  const cola = await pantalla("admin/solicitudes-cola.tsx", "SolicitudesCola", propsDe(panel.arbol(), "SolicitudesCola"), {
    resolverSolicitud,
  });
  await cola.tocar(boton);
}

const abrirEventos = (panel: Panel, acciones: Record<string, unknown>) =>
  pantalla("admin/eventos-seccion.tsx", "EventosSeccion", propsDe(panel.arbol(), "EventosSeccion"), {}, {
    stubs: { [ACCIONES_EVENTOS]: { cargarEventos: async () => ({ data: [EVENTO] }), ...acciones } },
  });

async function cancelarCafe(panel: Panel, cancelarEvento: () => Promise<unknown>) {
  const seccion = await abrirEventos(panel, { cancelarEvento });
  await seccion.tocar("Cancelar Café");
  (seccion.uno("titulo", "Cancelar evento") as unknown as { onConfirmar: () => void }).onConfirmar();
}

for (const [caso, hacer, lecturas] of [
  ["sacar a una persona", (p) => sacarAAna(p, async () => ({ data: { vetado: false } })), 2],
  ["sacar a quien ya habia salido", (p) => sacarAAna(p, async () => ({ error: "Esa persona no es miembro de la comunidad." })), 2],
  ["sacar sin saber si se hizo", (p) => sacarAAna(p, cortada), 2],
  ["que no deje sacarla", (p) => sacarAAna(p, async () => ({ error: "Un moderador solo puede sacar a miembros." })), 1],
  ["aceptar una solicitud", (p) => responderAEva(p, "Aceptar a Eva", async () => ({ data: { resueltaPorOtro: false } })), 2],
  ["aceptar una solicitud sin saber si se hizo", (p) => responderAEva(p, "Aceptar a Eva", cortada), 2],
  ["una solicitud que ya resolvio otra persona", (p) => responderAEva(p, "Rechazar a Eva", async () => ({ data: { resueltaPorOtro: true } })), 2],
  ["rechazar una solicitud", (p) => responderAEva(p, "Rechazar a Eva", async () => ({ data: { resueltaPorOtro: false } })), 1],
  ["cancelar un evento", (p) => cancelarCafe(p, async () => ({ data: {} })), 2],
  ["cancelar un evento sin saber si se hizo", (p) => cancelarCafe(p, cortada), 2],
  ["que no deje cancelar el evento", (p) => cancelarCafe(p, async () => ({ error: "Ese evento ya terminó." })), 1],
  [
    "guardar un evento",
    async (p) => (propsDe((await abrirEventos(p, {})).arbol(), "EventoFormSheet").onGuardado as () => void)(),
    2,
  ],
] satisfies Array<[string, (panel: Panel) => Promise<void>, number]>) {
  test(`numeros: ${caso} ${lecturas === 2 ? "provoca una segunda lectura" : "no los vuelve a leer"}`, async () => {
    assert.equal(await lecturasTras(hacer), lecturas);
  });
}

/** «Números» ya leidos (8 miembros) y una señal que la prueba cambia a mano. */
async function conSenal() {
  let version = 0;
  const numeros = await abrirNumeros(() => ({ communityId: COMUNIDAD, version }));
  await numeros.contestar(0, conMiembros(8));
  return {
    ...numeros,
    cambiar: () => {
      version += 1;
      numeros.pintar();
    },
  };
}

test("numeros: mientras se vuelven a leer siguen a la vista los de antes, sin «Cargando»", async () => {
  const numeros = await conSenal();
  numeros.cambiar();
  assert.equal(numeros.lecturas.length, 2);
  assert.equal(numeros.miembros(), 8);
  assert.doesNotMatch(numeros.texto(), /Cargando/);
  await numeros.contestar(1, conMiembros(7));
  assert.equal(numeros.miembros(), 7);
});

test("numeros: con dos cambios seguidos, la respuesta vieja que llega tarde se ignora", async () => {
  const numeros = await conSenal();
  numeros.cambiar();
  numeros.cambiar();
  await numeros.contestar(2, conMiembros(6));
  await numeros.contestar(1, conMiembros(7));
  assert.equal(numeros.miembros(), 6);
});

test("numeros: si la nueva lectura falla se quedan los de antes con su aviso, que se va al leerlos bien", async () => {
  const numeros = await conSenal();
  numeros.cambiar();
  await numeros.contestar(1, { error: FALLO });
  assert.equal(numeros.miembros(), 8);
  assert.ok(numeros.texto().includes(FALLO));

  numeros.cambiar();
  await numeros.contestar(2, conMiembros(7));
  assert.equal(numeros.miembros(), 7);
  assert.ok(!numeros.texto().includes(FALLO));
});

test("numeros: si falla la primera lectura solo hay aviso", async () => {
  const numeros = await abrirNumeros(() => ({ communityId: COMUNIDAD, version: 0 }));
  await numeros.contestar(0, { error: FALLO });
  assert.equal(numeros.miembros(), undefined);
  assert.ok(numeros.texto().includes(FALLO));
});
