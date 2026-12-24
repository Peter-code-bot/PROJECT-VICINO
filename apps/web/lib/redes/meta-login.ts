import "server-only";

/**
 * La ventana de Meta donde se da el permiso, y el canje de lo que devuelve. Las rutas
 * del viaje solo conocen estas dos funciones; lo que se le pregunta a Meta, y de dónde
 * sale cada respuesta, está en meta-canje.ts.
 *
 * La ventana es la de Facebook Login for Business: los permisos no van en la dirección,
 * los elige la configuración (`config_id`) de esa red en el panel de la app
 * (developers.facebook.com, documentation/facebook-login/facebook-login-for-business y
 * documentation/facebook-login/guides/advanced/manual-flow, consultadas el 23-dic-2026).
 * La de Instagram es la misma, con la configuración que se crea en «API setup with Unified
 * login»: no pide una página de Facebook
 * (documentation/instagram-platform/instagram-api-with-unified-login/get-started).
 */
import { randomUUID } from "node:crypto";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import { cifrarLlave, generarPase, huellaDePase, sePuedeCifrar } from "./cofre";
import { configuracionDeLaVentana, direccionDeMeta, idDeAppMeta, secretoAppMeta } from "./config";
import { origenDelViaje } from "./dominio-del-viaje";
import type { RedConectable } from "./estados-de-conexion";
import type { MotivoDelViaje } from "./finales-del-viaje";
import {
  cambiarCodigo, conSuLlave, cuentasDeInstagram, paginasCompartidas, permisosDeLaLlave, portafolioDe,
  type AppDeMeta, type CuentaDeMeta, type DeMeta,
} from "./meta-canje";
import { guardarLlaveDelViaje, reportarPaso } from "./viaje";

type Entorno = Record<string, string | undefined>;

/** Lo que se le espera a Meta entre todas las preguntas de una vuelta. La ruta dura más, porque después falta guardar. */
const TOPE_CON_META_MS = 40_000;

/** El mismo fetch, que además deja de esperar cuando se cumple el tope. */
const conTope = (tope: AbortSignal, hacerFetch: typeof fetch): typeof fetch => (direccion, opciones) =>
  hacerFetch(direccion, { ...opciones, signal: opciones?.signal ? AbortSignal.any([opciones.signal, tope]) : tope });

/** Un intento cuya vuelta la base ya dio por buena. */
export interface IntentoDeVuelta {
  intento: string;
  tienda: string;
  red: RedConectable;
}

/**
 * `por_confirmar`: la llave ya quedó cifrada en la base y falta que la tienda
 * confirme. Solo si dio todos los permisos que hacen falta para leer y contestar: si
 * falta uno, es `falta_permiso`. `cuentas` son los nombres de las que compartió; vacío
 * el que Meta no haya dado.
 */
export type CanjeEnMeta = { comprobante: string; cuentas: string[] } | { motivo: MotivoDelViaje };

interface Conectable {
  /** Los permisos sin los que no se puede leer o contestar. */
  permisos: readonly string[];
  /** Las cuentas que compartió, y donde se puede. */
  cuentas: (cliente: ClienteDeTienda) => Promise<DeMeta<CuentaDeMeta[]>>;
  /** Lo que lleva su ventana además de lo de todas. */
  ventana?: Record<string, string>;
}

/** Las redes que ya se pueden conectar. */
const CONECTABLES: Partial<Record<RedConectable, Conectable>> = {
  // La configuración pide además business_management, que no es de mensajes.
  messenger: { permisos: ["pages_messaging", "pages_manage_metadata", "pages_show_list", "pages_read_engagement"], cuentas: paginasCompartidas },
  // Con `prompt`, también a quien ya entró en Facebook se le ofrece entrar con su Instagram.
  instagram: { permisos: ["instagram_basic", "instagram_manage_messages"], cuentas: cuentasDeInstagram, ventana: { prompt: "login" } },
};

interface LoNecesario {
  app: Omit<AppDeMeta, "fetch">;
  configuracion: string;
  /** Meta lo compara, al canjear, con el que llevaba la ventana: los dos salen de aquí. */
  regreso: string;
}

/**
 * Todo lo que hace falta para llegar hasta el final, o null si falta algo: la app, su
 * configuración, su secreto o la clave del cofre. Se mira antes de abrir la ventana,
 * para no pedir un permiso que después no se podría guardar.
 */
function loNecesario(red: RedConectable, vicino: string, env: Entorno): LoNecesario | null {
  const [id, configuracion, secreto] = [idDeAppMeta(env), configuracionDeLaVentana(red, env), secretoAppMeta(env)];
  const origen = origenDelViaje(new URL(vicino).host);
  if (!id || !configuracion || !secreto || !origen || !sePuedeCifrar(env)) return null;
  return { app: { id, secreto, ...direccionDeMeta(env) }, configuracion, regreso: `${origen}/api/redes/vuelta` };
}

/**
 * A dónde va «Continuar con Meta». Meta devuelve `estado` en `state`. `vicino` es el sitio
 * del que salió el viaje. Null: no hay ventana que abrir.
 */
export function direccionEnMeta(red: RedConectable, estado: string, vicino: string, env: Entorno = process.env): string | null {
  const conectable = CONECTABLES[red];
  if (!conectable) return null;
  const con = loNecesario(red, vicino, env);
  if (!con) {
    reportarPaso("abrir", "sin_configurar");
    return null;
  }
  const parametros = new URLSearchParams({
    client_id: con.app.id,
    config_id: con.configuracion,
    redirect_uri: con.regreso,
    state: estado,
    response_type: "code",
    ...conectable.ventana,
  });
  return `https://www.facebook.com/${con.app.version}/dialog/oauth?${parametros}`;
}

/**
 * Cambia el código de la vuelta por la llave y la guarda. Puede lanzar, si no se sabe si
 * quedó guardada: quien la llama cierra el intento. Si Meta agota el tope no se guarda
 * nada, salvo que solo faltara el portafolio.
 *
 * La llave se cifra con la fila, la tienda y la red, que es con lo que se abre.
 */
export async function canjearEnMeta(
  { intento, tienda, red }: IntentoDeVuelta,
  codigo: string,
  { vicino, env = process.env, fetch: hacerFetch = fetch }: { vicino: string; env?: Entorno; fetch?: typeof fetch },
): Promise<CanjeEnMeta> {
  const conectable = CONECTABLES[red];
  const con = conectable ? loNecesario(red, vicino, env) : null;
  if (!conectable || !con) {
    reportarPaso("canjear", "sin_configurar");
    return { motivo: "meta_no_responde" };
  }
  const app: AppDeMeta = { ...con.app, fetch: conTope(AbortSignal.timeout(TOPE_CON_META_MS), hacerFetch) };

  const canje = await cambiarCodigo(app, codigo, con.regreso);
  if ("motivo" in canje) return canje;
  const { llave } = canje.dio;

  const dados = await permisosDeLaLlave(app, llave);
  if ("motivo" in dados) return dados;
  const { permisos, vence } = dados.dio;
  if (!conectable.permisos.every((permiso) => permisos.includes(permiso))) return { motivo: "falta_permiso" };

  const cliente = conSuLlave(app, llave);
  const cuentas = await conectable.cuentas(cliente);
  if ("motivo" in cuentas) return cuentas;
  if (cuentas.dio.length === 0) return { motivo: "sin_cuentas" };

  const [fila, comprobante] = [randomUUID(), generarPase()];
  await guardarLlaveDelViaje(intento, {
    fila,
    cifrada: cifrarLlave(llave, { fila, tienda, red }, env),
    permisos,
    opciones: cuentas.dio,
    comprobante: huellaDePase(comprobante),
    portafolio: await portafolioDe(cliente),
    configuracion: con.configuracion,
    vence: vence ?? canje.dio.vence,
  });
  return { comprobante, cuentas: cuentas.dio.map(({ nombre }) => nombre ?? "") };
}
