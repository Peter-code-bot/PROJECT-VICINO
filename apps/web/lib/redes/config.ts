/**
 * Las llaves de Meta para Instagram y Messenger. Es la misma app que WhatsApp, asi
 * que cada META_* es opcional: si falta, vale su WHATSAPP_*. El token si va aparte
 * (META_ACCESS_TOKEN), para encender estas redes sin tocar el de WhatsApp.
 */
import "server-only";

import {
  configuracionWhatsApp,
  direccionDeGraph,
  secretoAppWhatsApp,
  tokenVerificacionWebhook,
  type ConfiguracionWhatsApp,
  type DireccionDeGraph,
} from "@/lib/whatsapp/config";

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

/** La cadena del GET de verificacion (hub.verify_token). */
export const tokenVerificacionMeta = (env: Entorno = process.env): string | null => tokenVerificacionWebhook(conLosPropios(env));

/** El App Secret con el que Meta firma los avisos. */
export const secretoAppMeta = (env: Entorno = process.env): string | null => secretoAppWhatsApp(conLosPropios(env));
