import "server-only";

/**
 * Lo que pasa cuando la ventana de Meta termina, regrese por una dirección (api/redes/vuelta)
 * o con el código que manda la página de WhatsApp (api/redes/whatsapp/codigo): el canje, y lo
 * que va a enseñar «Listo».
 */
import type { RedConectable } from "./estados-de-conexion";
import { canjearEnMeta, type CanjeEnMeta } from "./meta-login";
import { claveDe, cookieDeFinal, cookieDeNavegador, resumenDeCuentas, sinCookie, type CookieDelViaje, type FinalDelViaje } from "./pases-del-viaje";
import { cancelarViaje, cerrarSinConectar, recibirVuelta, reportarPaso } from "./viaje";

type Vuelta = Exclude<Awaited<ReturnType<typeof recibirVuelta>>, string>;

interface VentanaTerminada {
  estado: string;
  /** El pase del navegador que abrió el boleto. */
  navegador: string;
  /** De dónde salió el viaje. */
  vicino: string;
  /** Las redes que terminan por esta ruta. */
  redes: readonly RedConectable[];
  /** El código, que la persona dijo que no, o nada que se entienda. */
  trajo: { codigo: string } | "cancelada" | null;
}

async function canjear(
  { intento_id: intento, negocio_id: tienda, red }: Vuelta,
  { vicino, navegador }: VentanaTerminada,
  codigo: string,
): Promise<CanjeEnMeta> {
  try {
    return await canjearEnMeta({ intento, tienda, red }, codigo, { vicino });
  } catch (error) {
    reportarPaso("canjear", error instanceof Error ? error.name : "desconocido");
    await cerrarSinConectar(intento, "meta_no_responde");
    // La llave pudo guardarse y perderse solo la respuesta: nadie tiene su comprobante, y así se tira ya.
    await cancelarViaje(navegador);
    return { motivo: "meta_no_responde" };
  }
}

async function comoTermino(vuelta: Vuelta, ventana: VentanaTerminada): Promise<CanjeEnMeta> {
  const { redes, trajo } = ventana;
  if (!redes.includes(vuelta.red)) {
    // La base ya gastó este viaje, y ese código no es de aquí: se cierra sin preguntarle nada a Meta.
    reportarPaso("volver", "otra_red");
    return { motivo: "vencida" };
  }
  if (trajo === "cancelada") return { motivo: "cancelada" };
  return trajo ? canjear(vuelta, ventana, trajo.codigo) : { motivo: "meta_no_responde" };
}

/**
 * Vale una vez, y solo con el estado y el navegador de ese viaje. Da las cookies con que
 * sigue: la del final, que lee «Listo», y la del navegador, que se queda si hay qué cancelar.
 * `no_vale`: no cuadra, o es la misma vuelta otra vez.
 */
export async function terminarVuelta(ventana: VentanaTerminada): Promise<CookieDelViaje[] | "no_vale" | "sin_base"> {
  const { estado, navegador } = ventana;
  const vuelta = await recibirVuelta({ estado, navegador });
  if (typeof vuelta === "string") return vuelta;

  const canje = await comoTermino(vuelta, ventana);
  if ("motivo" in canje) await cerrarSinConectar(vuelta.intento_id, canje.motivo);
  const como: FinalDelViaje["como"] = "motivo" in canje
    ? { que: "sin_conectar", motivo: canje.motivo }
    : { que: "por_confirmar", comprobante: canje.comprobante, ...resumenDeCuentas(canje.cuentas) };

  const { red, superficie, tienda, usuario, desde } = vuelta;
  const clave = claveDe(estado);
  // Sin nada que confirmar tampoco hay qué cancelar. Si lo hay, la cookie dura lo mismo que el final.
  const suya = cookieDeNavegador(clave, navegador);
  return [cookieDeFinal(clave, { red, superficie, tienda, usuario, desde, como }), como.que === "por_confirmar" ? suya : sinCookie(suya)];
}
