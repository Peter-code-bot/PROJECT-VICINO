// Configuracion de las funciones de pagos, leida de los secretos. Modulo puro:
// recibe la funcion de lectura (Deno.env.get en arranque.ts, un objeto en las
// pruebas). Los errores nombran la variable, nunca su valor.
import type { ConfigPagos, IdProveedor } from "./tipos.ts";

type Leer = (nombre: string) => string | undefined;

function incompleta(nombre: string): never {
  throw new Error(`config_incompleta:${nombre}`);
}

function invalida(nombre: string): never {
  throw new Error(`config_invalida:${nombre}`);
}

function valor(leer: Leer, nombre: string): string | null {
  const v = leer(nombre);
  if (v === undefined) return null;
  const limpio = v.trim();
  return limpio === "" ? null : limpio;
}

function sitio(crudo: string, modo: "prueba" | "produccion"): string {
  let url: URL;
  try {
    url = new URL(crudo);
  } catch {
    return invalida("PAGOS_SITIO_URL");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const valido = url.protocol === "https:" || (url.protocol === "http:" && local && modo === "prueba");
  if (!valido || url.username !== "" || url.password !== "") invalida("PAGOS_SITIO_URL");
  if (local && modo === "produccion") invalida("PAGOS_SITIO_URL");
  // Solo el origen: las rutas de vuelta se arman en los manejadores.
  return url.origin;
}

/**
 * Lee y valida la configuracion. Reglas:
 * - PAGOS_MODO (`prueba` | `produccion`) y PAGOS_PROVEEDOR (`stripe` | `falso`) son obligatorios.
 * - El proveedor falso nunca corre con `produccion`.
 * - La llave de Stripe es restringida: `rk_test_` en prueba, `rk_live_` en produccion
 *   (una `sk_` se rechaza); la publicable `pk_test_` / `pk_live_` igual; el webhook `whsec_`.
 *   Con `stripe` las tres son obligatorias.
 * - PAGOS_SITIO_URL obligatoria y https (http://localhost solo en prueba).
 * - PAGOS_HABILITADO apagado salvo que valga exactamente `true`.
 * - PAGOS_TRABAJADOR_SECRET opcional (sin el, el trabajador rechaza todo), de 32 o mas caracteres.
 */
export function leerConfig(leer: Leer): ConfigPagos {
  const modoCrudo = valor(leer, "PAGOS_MODO");
  if (modoCrudo === null) incompleta("PAGOS_MODO");
  if (modoCrudo !== "prueba" && modoCrudo !== "produccion") invalida("PAGOS_MODO");
  const modo: "prueba" | "produccion" = modoCrudo;

  const proveedorCrudo = valor(leer, "PAGOS_PROVEEDOR");
  if (proveedorCrudo === null) incompleta("PAGOS_PROVEEDOR");
  if (proveedorCrudo !== "stripe" && proveedorCrudo !== "falso") invalida("PAGOS_PROVEEDOR");
  const proveedor: IdProveedor = proveedorCrudo;
  if (proveedor === "falso" && modo !== "prueba") invalida("PAGOS_PROVEEDOR");

  const sitioCrudo = valor(leer, "PAGOS_SITIO_URL");
  if (sitioCrudo === null) incompleta("PAGOS_SITIO_URL");
  const sitioUrl = sitio(sitioCrudo, modo);

  const sufijo = modo === "prueba" ? "test_" : "live_";

  const stripeSecreta = valor(leer, "STRIPE_SECRET_KEY");
  if (stripeSecreta !== null && !stripeSecreta.startsWith(`rk_${sufijo}`)) invalida("STRIPE_SECRET_KEY");
  const stripePublicable = valor(leer, "STRIPE_PUBLISHABLE_KEY");
  if (stripePublicable !== null && !stripePublicable.startsWith(`pk_${sufijo}`)) {
    invalida("STRIPE_PUBLISHABLE_KEY");
  }
  const stripeWebhook = valor(leer, "STRIPE_WEBHOOK_SECRET");
  if (stripeWebhook !== null && !stripeWebhook.startsWith("whsec_")) invalida("STRIPE_WEBHOOK_SECRET");

  if (proveedor === "stripe") {
    if (stripeSecreta === null) incompleta("STRIPE_SECRET_KEY");
    if (stripePublicable === null) incompleta("STRIPE_PUBLISHABLE_KEY");
    if (stripeWebhook === null) incompleta("STRIPE_WEBHOOK_SECRET");
  }

  const trabajadorSecreto = valor(leer, "PAGOS_TRABAJADOR_SECRET");
  if (trabajadorSecreto !== null && trabajadorSecreto.length < 32) invalida("PAGOS_TRABAJADOR_SECRET");

  const sentryDsn = valor(leer, "SENTRY_DSN");
  if (sentryDsn !== null && !sentryDsn.startsWith("https://")) invalida("SENTRY_DSN");

  return {
    habilitado: valor(leer, "PAGOS_HABILITADO") === "true",
    proveedor,
    modo,
    sitioUrl,
    stripeSecreta,
    stripeWebhook,
    stripePublicable,
    trabajadorSecreto,
    sentryDsn,
  };
}
