/**
 * Las llaves de Meta para Instagram y Messenger. Es la misma app que WhatsApp, asi
 * que cada META_* es opcional: si falta, vale su WHATSAPP_*. El token si va aparte
 * (META_ACCESS_TOKEN), para encender estas redes sin tocar el de WhatsApp.
 *
 * Y lo de «Mis redes», donde cada tienda conecta las tres con su permiso.
 */
import "server-only";

import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import {
  configuracionWhatsApp,
  direccionDeGraph,
  secretoAppWhatsApp,
  tokenVerificacionWebhook,
  type ConfiguracionWhatsApp,
  type DireccionDeGraph,
} from "@/lib/whatsapp/config";
import type { RedConectable } from "./estados-de-conexion";

type Entorno = Record<string, string | undefined>;

/** El entorno con los valores propios puestos en el lugar de los de WhatsApp. */
const conLosPropios = (env: Entorno): Entorno => ({
  WHATSAPP_ACCESS_TOKEN: env.META_ACCESS_TOKEN?.trim() || env.WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_GRAPH_VERSION: env.META_GRAPH_VERSION?.trim() || env.WHATSAPP_GRAPH_VERSION,
  WHATSAPP_VERIFY_TOKEN: env.META_VERIFY_TOKEN?.trim() || env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_APP_SECRET: env.META_APP_SECRET?.trim() || env.WHATSAPP_APP_SECRET,
});

/** Lo que hace falta para hablar con Graph. `null` sin token: se recibe, pero no se contesta. */
export const configuracionMeta = (env: Entorno = process.env): ConfiguracionWhatsApp | null => configuracionWhatsApp(conLosPropios(env));

/** A donde se llama cuando la llave es la de una tienda. */
export const direccionDeMeta = (env: Entorno = process.env): DireccionDeGraph => direccionDeGraph(conLosPropios(env));

/**
 * El secreto y la direccion con que se usa la llave de una tienda en esa red. WhatsApp va con los
 * suyos: con ese secreto se comprueban tambien sus avisos.
 */
export const appDeLaRed = (red: RedConectable, env: Entorno = process.env): DireccionDeGraph & { secreto: string | null } =>
  red === "whatsapp"
    ? { ...direccionDeGraph(env), secreto: secretoAppWhatsApp(env) }
    : { ...direccionDeMeta(env), secreto: secretoAppMeta(env) };

/** La cadena del GET de verificacion (hub.verify_token). */
export const tokenVerificacionMeta = (env: Entorno = process.env): string | null => tokenVerificacionWebhook(conLosPropios(env));

/** El App Secret con el que Meta firma los avisos. */
export const secretoAppMeta = (env: Entorno = process.env): string | null => secretoAppWhatsApp(conLosPropios(env));

/** Los ids de Meta que usa la bandeja: solo cifras. La base exige la misma forma. */
export const RE_ID_DE_META = /^[0-9]{5,32}$/;

function idPuesto(valor: string | undefined): string | null {
  const id = valor?.trim() ?? "";
  return RE_ID_DE_META.test(id) ? id : null;
}

/** El id de la app donde la persona da el permiso. No es secreto: va en la direccion de la ventana. */
export const idDeAppMeta = (env: Entorno = process.env): string | null => idPuesto(env.META_APP_ID);

/** La configuracion de Facebook Login for Business de cada red: dice que permisos se piden. Tampoco es secreta. */
const VARIABLE_DE_LA_VENTANA: Record<RedConectable, string> = {
  instagram: "META_LOGIN_CONFIG_INSTAGRAM",
  messenger: "META_LOGIN_CONFIG_MESSENGER",
  whatsapp: "META_LOGIN_CONFIG_WHATSAPP",
};

/**
 * Si esta encendida la bandeja donde se contesta esa red. Conectar con ella apagada no serviria:
 * a Instagram y a Messenger se les contesta un 404, y a la hora Meta deja de avisar; lo de
 * WhatsApp se guarda, pero en Mensajes no aparece.
 */
const CON_SU_BANDEJA: Record<RedConectable, boolean> = {
  instagram: BANDEJA_META_ACTIVA,
  messenger: BANDEJA_META_ACTIVA,
  whatsapp: BANDEJA_WHATSAPP_ACTIVA,
};

/** Con la que se abre la ventana de esa red. `null`: todavia no se puede conectar. */
export const configuracionDeLaVentana = (red: RedConectable, env: Entorno = process.env): string | null =>
  CON_SU_BANDEJA[red] ? idPuesto(env[VARIABLE_DE_LA_VENTANA[red]]) : null;
