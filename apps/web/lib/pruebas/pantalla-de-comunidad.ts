/**
 * Monta una pantalla de comunidades sin navegador, con sus acciones de servidor
 * cambiadas, y apunta los avisos y las navegaciones.
 */
import assert from "node:assert/strict";
import { MENSAJE_OTRA_VERSION } from "../sin-lanzar";
import { buscarElementos, buscarPorProp, cargarReal } from "./cargar-real";
import { pintorDeCliente } from "./pintar-cliente";

export type Props = Record<string, unknown> & { onClick?: () => unknown };

export const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const ACCIONES = "@/app/(marketplace)/comunidades/actions";
export const ACCIONES_MIEMBROS = "@/app/(marketplace)/comunidades/acciones-miembros";
export const ACCIONES_INVITACIONES = "@/app/(marketplace)/comunidades/acciones-invitaciones";
export const ACCIONES_EVENTOS = "@/app/(marketplace)/comunidades/acciones-eventos";
export const ACCIONES_MANDO = "@/app/(marketplace)/comunidades/acciones-mando";
/** De cada pantalla solo se cargan de verdad estas piezas; lo demas no pinta nada. */
const REALES = [
  "@/hooks/use-infinite-cursor",
  "@/hooks/use-optimistic-mutation",
  "@/lib/avisar-error",
  "@/lib/cortar-texto",
  "@/lib/sin-lanzar",
  "@/lib/net/fallo-de-red",
  "@/lib/nuevo-uuid",
  "@/lib/textos-de-error",
  "@/lib/comunidades/al-dia",
  "@/lib/comunidades/borrador-descripcion",
  "@/lib/comunidades/borrador-muro",
  "@/lib/comunidades/errores",
  "@/lib/comunidades/eventos/vista-evento",
  "@/lib/comunidades/confirmar-nombre",
  "@/lib/comunidades/invitaciones",
  "@/lib/comunidades/miembros",
  "@/lib/comunidades/muro-al-dia",
  "@/lib/comunidades/relacion",
  "@vicino/shared",
];

export const cortada = async () => {
  throw new TypeError("Failed to fetch");
};
/** Lo que lanza Next si la pagina es de un despliegue anterior. */
export const deOtraVersion = async () => {
  throw Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });
};
export const reposo = () => new Promise((listo) => setImmediate(listo));
/** El aviso de una pagina de la version anterior, con el boton para actualizarla: dentro de la app no hay otro. */
export const AVISO_DE_OTRA_VERSION = ["mal", MENSAJE_OTRA_VERSION, "Actualizar"];

/** El sessionStorage de una pestaña: sobrevive a que la pagina se vuelva a cargar. */
export function pestana(guardado = new Map<string, string>()) {
  return {
    guardado,
    getItem: (clave: string) => guardado.get(clave) ?? null,
    setItem: (clave: string, valor: string) => void guardado.set(clave, valor),
    removeItem: (clave: string) => void guardado.delete(clave),
  };
}

/** Carga una pantalla con sus acciones cambiadas y apunta avisos y navegaciones. */
export async function pantalla<P>(
  archivo: string,
  componente: string,
  props: P,
  acciones: Record<string, unknown>,
  {
    stubs = {},
    primerEfecto = false,
    sessionStorage = pestana(),
  }: { stubs?: Record<string, object>; primerEfecto?: boolean; sessionStorage?: object } = {},
) {
  // Con un tercer dato si el aviso lleva boton: lo que dice.
  const avisos: Array<["bien" | "mal" | "nota", string] | ["mal", string, string]> = [];
  const rutas: string[] = [];
  const pintor = pintorDeCliente();
  /** Lo que la pantalla pide sola va por una ruta: contesta el doble de esa accion, venga del modulo que venga. */
  const dobles = new Map([acciones, ...Object.values(stubs)].flatMap((modulo) => Object.entries(modulo)));
  const enSegundoPlano = (accion: string) => (...datos: unknown[]) => (dobles.get(accion) as (...datos: unknown[]) => unknown)(...datos);
  // El pintor no corre efectos: solo se corren al montar, y solo en la pantalla que los necesita para verse.
  let montando = primerEfecto;
  const modulo = await cargarReal<Record<string, (props: P) => unknown>>(`components/comunidades/${archivo}`, {
    aislarEntrada: { reales: REALES },
    globales: { window: new EventTarget(), document: { body: null, addEventListener() {}, removeEventListener() {} }, sessionStorage },
    stubs: {
      react: {
        ...pintor.react,
        useCallback: (fn: unknown) => fn,
        useMemo: (crear: () => unknown) => crear(),
        useId: () => "id",
        startTransition: (fn: () => void) => fn(),
        useEffect: (efecto: () => unknown) => {
          if (montando) efecto();
        },
      },
      sonner: {
        toast: {
          success: (texto: string) => avisos.push(["bien", texto]),
          error: (texto: string, opciones?: { action?: { label: string } }) =>
            avisos.push(opciones?.action ? ["mal", texto, opciones.action.label] : ["mal", texto]),
          info: (texto: string) => avisos.push(["nota", texto]),
        },
      },
      "next/navigation": {
        useRouter: () => ({
          refresh: () => rutas.push("refresh"),
          replace: (ruta: string) => rutas.push(ruta),
          back: () => rutas.push("back"),
        }),
      },
      [ACCIONES]: acciones,
      "@/lib/net/segundo-plano": { enSegundoPlano },
      ...stubs,
    },
  });
  const pintada = pintor.montar(modulo[componente] as (props: P) => unknown, props);
  pintada.arbol();
  montando = false;
  return {
    avisos,
    rutas,
    ...pintada,
    /** Las props del unico elemento cuyo `prop` vale `valor`. */
    uno: (prop: string, valor: unknown): Props => {
      const hallados = buscarPorProp(pintada.arbol(), prop, valor);
      assert.equal(hallados.length, 1, `${prop}=${String(valor)}`);
      return hallados[0] as Props;
    },
    escribir: (tipo: "input" | "textarea" | "select", value: string) => {
      const campo = buscarElementos(pintada.arbol(), tipo)[0]?.props as { onChange: (evento: unknown) => void };
      campo.onChange({ target: { value } });
    },
    enviarFormulario: async () => {
      const formulario = buscarElementos(pintada.arbol(), "form")[0]?.props as { onSubmit: (evento: unknown) => void };
      formulario.onSubmit({ preventDefault: () => {} });
      await reposo();
    },
  };
}
