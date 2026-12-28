import type { Stripe } from "@stripe/stripe-js";
import { conTope, esTope } from "../auth/con-tope";
import { rutaDePago } from "./acciones";
import type { EstadoOrden } from "./tipos";

/**
 * Logica de la pantalla /pagar/[orden], sin React ni red, para probarla con
 * node:test. La pantalla (app/(marketplace)/pagar/[orden]/pagar-orden.tsx)
 * solo pinta lo que sale de aqui.
 */

/** Lo que dice la pantalla antes del formulario de la tarjeta (riesgo de debito del design). */
export const TEXTO_APARTADO =
  "Tu banco aparta el monto en tu tarjeta, pero nadie lo cobra todavía. Solo se cobra cuando " +
  "revisas el producto y le das tu código al vendedor. Si la entrega no ocurre, el apartado se libera.";
export const TEXTO_DEBITO =
  "Con tarjeta de débito, tu banco puede mostrar el apartado como un cargo desde ahora. Si la " +
  "venta se cancela o vence, el banco lo libera, aunque algunos tardan unos días.";
/** El cobro es de la cuenta de Stripe de quien vende. Si ahi no puso el nombre de su negocio, puede salir su pagina. */
export const TEXTO_ESTADO_DE_CUENTA =
  "En tu estado de cuenta, el cargo no sale a nombre de VICINO. Sale lo que registró quien te " +
  "vende: su nombre, el de su negocio o la dirección de su página web.";

type CargarStripe = (llave: string, opciones: { stripeAccount: string }) => Promise<Stripe | null>;

const enMemoria = new Map<string, Promise<Stripe | null>>();

/**
 * loadStripe espera su script sin limite, y mientras tanto otra llamada se cuelga de esa misma descarga. Con este aviso
 * la da por perdida y lo pide otra vez: asi el reintento no espera a una conexion que ya se cayo.
 */
function darPorPerdidaLaDescarga(): void {
  if (typeof document === "undefined") return;
  document.querySelectorAll('script[src^="https://js.stripe.com/"]').forEach((script) => script.dispatchEvent(new Event("error")));
}

/**
 * Stripe.js para la cuenta del vendedor (cargos directos): `stripeAccount` va
 * en la carga, no en cada llamada. Una sola carga por llave y cuenta, porque
 * <Elements> exige que la promesa no cambie entre renders. `cargar` se inyecta
 * en las pruebas; en la pantalla es loadStripe de @stripe/stripe-js/pure, que
 * no mete el script de Stripe hasta que se llama. Si no termina en 20 segundos, falla como si no hubiera conexion.
 */
export function cargarStripeDeCuenta(llave: string, cuenta: string, cargar: CargarStripe): Promise<Stripe | null> {
  const clave = `${llave}\u0000${cuenta}`;
  let promesa = enMemoria.get(clave);
  if (!promesa) {
    promesa = conTope(cargar(llave, { stripeAccount: cuenta })).catch((error: unknown) => {
      // Una carga fallida (red, bloqueador) no se queda en memoria: el reintento vuelve a pedirla.
      enMemoria.delete(clave);
      if (esTope(error)) darPorPerdidaLaDescarga();
      throw error;
    });
    enMemoria.set(clave, promesa);
  }
  return promesa;
}

/** Solo para pruebas. */
export function olvidarCargasDeStripe(): void {
  enMemoria.clear();
}

/**
 * A donde regresa Stripe si el banco pide salir de la pagina (3D Secure fuera
 * del iframe, metodos con redireccion). Siempre el mismo origen de la app; la
 * pantalla pregunta como va el pago cada vez que se abre.
 */
export function urlDeRegreso(origen: string, ordenId: string): string {
  return new URL(rutaDePago(ordenId), origen).toString();
}

export type SiguientePaso =
  | { tipo: "pagar" }
  | { tipo: "apartado" }
  | { tipo: "cerrada"; mensaje: string };

/**
 * Que hace la pantalla con el estado que devuelve `sincronizar`. Solo
 * `autorizada` cuenta como apartado: la pantalla nunca lo da por hecho con la
 * sola respuesta de Stripe.js, la funcion vuelve a leer el PaymentIntent (I1).
 * Despues de ahi (el codigo ya se dio, hay un reclamo) lo cuenta la tarjeta del
 * chat: aqui se llega con el boton de atras del telefono o desde otra pestaña.
 */
export function siguientePaso(estado: EstadoOrden): SiguientePaso {
  switch (estado) {
    case "pendiente_pago":
      return { tipo: "pagar" };
    case "autorizada":
      return { tipo: "apartado" };
    case "captura_pendiente":
    case "captura_fallida":
    case "cobrada":
    case "en_disputa":
      return { tipo: "cerrada", mensaje: "Este pago ya avanzó. Mira cómo va en el chat." };
    case "cancelada":
      return { tipo: "cerrada", mensaje: "Esta orden se canceló. No se cobró nada; si tu banco apartó el monto, lo libera." };
    case "expirada":
      return { tipo: "cerrada", mensaje: "Se acabó el tiempo para pagar esta orden. No se cobró nada; si tu banco apartó el monto, lo libera. Puedes pedirle al vendedor una nueva." };
    case "reembolsada":
      return { tipo: "cerrada", mensaje: "Esta orden ya se reembolsó." };
  }
}

/** Ruta del chat al que vuelve el comprador; sin chat (orden anonima tras una baja), a mensajes. */
export function rutaDeRegresoAlChat(chatId: string | null): string {
  return chatId ? `/chat/${encodeURIComponent(chatId)}` : "/chat";
}
