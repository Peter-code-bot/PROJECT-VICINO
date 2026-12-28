/**
 * Monta la hoja de crear o editar un evento, con su formulario, sin navegador:
 * se escribe, se toca y se vuelve a cargar la pagina. Lo usan las pruebas de
 * evento-form-sheet.
 */
import assert from "node:assert/strict";
import { cargarReal } from "./cargar-real";
import { ACCIONES_EVENTOS, COMUNIDAD, pestana, reposo } from "./pantalla-de-comunidad";
import { pintorDeCliente, textoDe } from "./pintar-cliente";

interface Elemento {
  type: { name?: string } | string;
  key: string | null;
  props: Record<string, unknown> & { children?: unknown };
}

export function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const elemento = nodo as Elemento;
  return [elemento, ...elementos(elemento.props.children)];
}

export const llamado = (nombre: string) => (e: Elemento) => typeof e.type === "function" && e.type.name === nombre;

/** Un pintor con useEffect como el de React: al montar y al cambiar lo que mira. */
function pintorConEfectos() {
  const pintor = pintorDeCliente();
  const useEffect = (efecto: () => unknown, deps: unknown[]) => {
    const previo = (pintor.react.useRef as (v: null) => { current: { deps: unknown[]; limpiar: unknown } | null })(null);
    if (previo.current && deps.every((d, i) => Object.is(d, previo.current?.deps[i]))) return;
    if (typeof previo.current?.limpiar === "function") previo.current.limpiar();
    previo.current = { deps, limpiar: efecto() };
  };
  return {
    react: { ...pintor.react, useEffect } as Record<string, (...args: unknown[]) => unknown>,
    pintar: (componente: (p: unknown) => unknown, props: unknown) => pintor.montar(componente, props).arbol(),
  };
}

export const EVENTO = {
  id: "00000000-0000-4000-8000-0000000000e1",
  community_id: COMUNIDAD,
  titulo: "Bazar de diciembre",
  descripcion: "",
  inicia_at: "2099-12-25T01:30:00.123456+00:00",
  termina_at: null,
  lugar_nombre: "Parque Juárez",
  lugar_direccion: "Av. Juárez 1, Puebla",
  lugar_lat: 19.04,
  lugar_lng: -98.2,
  foto_path: null as string | null,
  cupo: null,
  asistentes_count: 0,
  yo_asisto: false,
  cancelado_at: null,
  post_id: null,
};

export type Evento = typeof EVENTO & { foto_url?: string | null };

export interface Opciones {
  sessionStorage?: object;
  miUserId?: string;
  communityId?: string;
  evento?: Evento | null;
  guardar?: (datos: unknown) => Promise<unknown>;
}

/** Abre la pagina con el formulario abierto: cada llamada es una carga nueva. */
export async function abrir({
  sessionStorage = pestana(),
  miUserId = "yo",
  communityId = COMUNIDAD,
  evento = null,
  guardar = async () => ({ data: {} }),
}: Opciones = {}) {
  const pintorHoja = pintorConEfectos();
  let pintorFormulario = pintorConEfectos();
  let enUso = pintorHoja;
  let llave: string | null = null;
  const hook = (nombre: string) => (...args: unknown[]) => enUso.react[nombre]!(...args);
  /** Lo que paso con las fotos del almacen, en orden. */
  const fotos: string[] = [];
  let subidas = 0;
  const { EventoFormSheet } = await cargarReal<{ EventoFormSheet: (p: unknown) => unknown }>(
    "components/comunidades/eventos/evento-form-sheet.tsx",
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/lib/accion-de-otra-version",
          "@/lib/sin-lanzar",
          "@/lib/comunidades/borrador-evento",
          "@/lib/comunidades/errores",
          "@/lib/comunidades/eventos/formulario-evento",
          "./guardar-evento",
        ],
      },
      globales: { sessionStorage, URL: { createObjectURL: () => "blob:foto", revokeObjectURL() {} } },
      stubs: {
        react: {
          useState: hook("useState"),
          useRef: hook("useRef"),
          useEffect: hook("useEffect"),
          useCallback: (fn: unknown) => fn,
          useId: () => "id",
        },
        sonner: { toast: { success() {}, error() {} } },
        "@sentry/nextjs": { captureException() {} },
        "@/lib/supabase/client": {
          createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: miUserId } } }) } }),
        },
        "@/lib/comunidades/media": {
          subirImagenesComunidad: async () => {
            const ruta = `${communityId}/${miUserId}/${++subidas}.webp`;
            fotos.push(`sube ${ruta}`);
            return [ruta];
          },
          esRutaDeAutor: (ruta: string) => ruta.startsWith(`${communityId}/${miUserId}/`),
        },
        "@/lib/comunidades/descartar-fotos": {
          descartarFotosDeComunidad: async (rutas: string[]) => {
            fotos.push(...rutas.map((ruta) => `borra ${ruta}`));
          },
        },
        [ACCIONES_EVENTOS]: { crearEvento: guardar, editarEvento: guardar },
      },
    },
  );

  let open = true;
  let listasPedidas = 0;
  const props = () => ({
    communityId,
    miUserId,
    evento,
    open,
    onClose: () => { open = false; },
    onGuardado: () => { listasPedidas += 1; },
  });

  /** Dos veces: lo que cambia al pintar, o en un efecto, se ve en la segunda. */
  function pintarHoja(): unknown {
    enUso = pintorHoja;
    pintorHoja.pintar(EventoFormSheet, props());
    return pintorHoja.pintar(EventoFormSheet, props());
  }

  /** La hoja y su formulario; con otra llave, React lo montaria de nuevo. */
  function pintar(): unknown {
    const hoja = pintarHoja();
    const formulario = elementos(hoja).find(llamado("FormularioEvento"));
    assert.ok(formulario, "la hoja ya no pinta el formulario");
    if (llave !== null && formulario.key !== llave) pintorFormulario = pintorConEfectos();
    llave = formulario.key;
    enUso = pintorFormulario;
    const Formulario = formulario.type as unknown as (p: unknown) => unknown;
    pintorFormulario.pintar(Formulario, formulario.props);
    return pintorFormulario.pintar(Formulario, formulario.props);
  }
  pintar();

  const uno = (que: string, cual: (e: Elemento) => boolean): Elemento["props"] => {
    const hallado = elementos(pintar()).find(cual);
    assert.ok(hallado, `el formulario ya no pinta ${que}`);
    return hallado.props;
  };
  const campo = (etiqueta: string) =>
    uno(etiqueta, (e) => e.props.etiqueta === etiqueta) as { valor: string; onCambio: (v: string) => void };
  const inicio = () =>
    uno("Inicio", (e) => e.props.leyenda === "Inicio") as {
      fecha: string;
      hora: string;
      onFecha: (v: string) => void;
      onHora: (v: string) => void;
    };
  const mapa = () =>
    uno("el mapa", llamado("Vacio(default)")) as {
      initialLat?: number;
      initialLng?: number;
      onChange: (punto: { lat: number; lng: number; address: string } | null) => void;
    };
  const boton = (nombre: string) =>
    uno(`«${nombre}»`, (e) => e.type === "button" && textoDe(e).trim() === nombre);
  const tocar = async (nombre: string) => {
    (boton(nombre).onClick as () => void)();
    await reposo();
    pintar();
  };

  return {
    campo,
    descripcion: () => uno("la descripción", (e) => e.type === "textarea").value,
    inicio,
    mapa,
    boton,
    /** Lo que dice cada boton, en orden. */
    botones: () => elementos(pintar()).filter((e) => e.type === "button").map((e) => textoDe(e).trim()),
    tocar,
    escribir: (etiqueta: string, texto: string) => {
      campo(etiqueta).onCambio(texto);
      pintar();
    },
    elegirFoto: () => {
      (uno("la foto", llamado("Vacio(EventoFotoCampo)")).onElegir as (f: File) => void)(new File(["x"], "foto.jpg"));
      pintar();
    },
    quitarFoto: () => {
      (uno("la foto", llamado("Vacio(EventoFotoCampo)")).onQuitar as () => void)();
      pintar();
    },
    /** Lo que se ve en el campo de la foto. */
    foto: () => uno("la foto", llamado("Vacio(EventoFotoCampo)")).vista,
    fotos,
    /** Cuantas veces se volvio a pedir la lista de eventos. */
    listasPedidas: () => listasPedidas,
    /** La X, el fondo o Escape: la hoja los trata igual. */
    cerrar: () => {
      (elementos(pintarHoja())[0]!.props.onClose as () => void)();
      pintar();
    },
    reabrir: () => {
      open = true;
      pintar();
    },
    abierta: () => open,
    texto: () => textoDe(pintar()),
    llenar: () => {
      campo("Título").onCambio("Limpieza del parque");
      inicio().onFecha("2099-12-24");
      inicio().onHora("19:30");
      campo("Nombre del lugar").onCambio("Junto a la fuente");
      mapa().onChange({ lat: 19.05, lng: -98.21, address: "Av. Reforma 2, Puebla" });
      pintar();
    },
  };
}
