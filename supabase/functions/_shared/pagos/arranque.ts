// Arma las dependencias de cada funcion de pagos (solo Deno). Los manejadores
// son puros y reciben esto; las pruebas les pasan dobles.
import { leerConfig } from "./config.ts";
import { crearProveedorFalso } from "./proveedor-falso.ts";
import { crearProveedorStripe } from "./proveedor-stripe.ts";
import { iniciarSentry } from "./sentry.ts";
import { clienteServicio, enPausaGeneral, usuarioDePeticion } from "./supabase.ts";
import type { ConfigPagos, DepsBase, ProveedorPagos } from "./tipos.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

function elegirProveedor(config: ConfigPagos): ProveedorPagos {
  if (config.proveedor === "falso") {
    // leerConfig ya lo impide; se vuelve a comprobar aqui, donde se elige.
    if (config.modo !== "prueba") throw new Error("config_invalida:PAGOS_PROVEEDOR");
    return crearProveedorFalso();
  }
  if (!config.stripeSecreta) throw new Error("config_incompleta:STRIPE_SECRET_KEY");
  return crearProveedorStripe({ secreta: config.stripeSecreta, webhook: config.stripeWebhook });
}

/** Lanza al arrancar si la configuracion no es valida: la funcion no sirve nada a medias. */
export function depsBase(): DepsBase {
  const config = leerConfig((nombre) => Deno.env.get(nombre));
  return {
    config,
    servicio: clienteServicio(),
    enPausaGeneral,
    proveedor: elegirProveedor(config),
    usuario: usuarioDePeticion,
    avisar: iniciarSentry(config.sentryDsn),
    esperarAlFondo: (p) => {
      // Un fallo al fondo no tumba la funcion: el trabajador reintenta.
      const seguro = p.catch(() => undefined);
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(seguro);
    },
  };
}
