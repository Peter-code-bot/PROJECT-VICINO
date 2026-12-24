import type { NextRequest } from "next/server";
import { canjearEnMeta, type CanjeEnMeta } from "@/lib/redes/meta-login";
import {
  RE_ESTADO, RE_PASE, claveDe, cookieDeFinal, cookieDeNavegador, nombreDeNavegador, resumenDeCuentas, sinCookie, type FinalDelViaje,
} from "@/lib/redes/pases-del-viaje";
import { aListo, cabeOtro, noExiste, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";
import { cancelarViaje, cerrarSinConectar, recibirVuelta, reportarPaso } from "@/lib/redes/viaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Meta tiene su propio tope (TOPE_CON_META_MS, en meta-login.ts); lo que sobra es para la base. */
export const maxDuration = 60;

type Vuelta = Exclude<Awaited<ReturnType<typeof recibirVuelta>>, string>;

/** De dónde salió el viaje, y qué navegador lo trae. */
interface DeDonde {
  vicino: string;
  navegador: string;
}

async function canjear({ intento_id: intento, negocio_id: tienda, red }: Vuelta, { vicino, navegador }: DeDonde, codigo: string): Promise<CanjeEnMeta> {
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

/** De lo que trae la dirección solo cuentan `code` y si la persona dijo que no. */
async function comoTermino(vuelta: Vuelta, deDonde: DeDonde, parametros: URLSearchParams): Promise<FinalDelViaje["como"]> {
  const codigo = parametros.get("code");
  const canje: CanjeEnMeta = parametros.get("error") === "access_denied"
    ? { motivo: "cancelada" }
    : codigo ? await canjear(vuelta, deDonde, codigo) : { motivo: "meta_no_responde" };
  if ("comprobante" in canje) return { que: "por_confirmar", comprobante: canje.comprobante, ...resumenDeCuentas(canje.cuentas) };
  await cerrarSinConectar(vuelta.intento_id, canje.motivo);
  return { que: "sin_conectar", motivo: canje.motivo };
}

/**
 * GET conectar.vicinomarket.com/api/redes/vuelta?state=…&code=…: a donde regresa la
 * ventana de Meta. Vale una vez y solo en el navegador que abrió el boleto. Siempre
 * manda a «Listo»; a dónde se vuelve desde ahí lo dice la base.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  if (!vicino) return noExiste();
  const { searchParams: parametros } = request.nextUrl;
  const estado = parametros.get("state") ?? "";
  if (!RE_ESTADO.test(estado)) return aListo(null);
  const clave = claveDe(estado);
  const navegador = request.cookies.get(nombreDeNavegador(clave))?.value ?? "";
  if (!RE_PASE.test(navegador) || !(await cabeOtro(request))) return aListo(clave);

  // Si no cuadra, o es la misma vuelta recargada, «Listo» enseña lo que ya hubiera de ese intento.
  const vuelta = await recibirVuelta({ estado, navegador });
  if (typeof vuelta === "string") return aListo(clave);

  const { red, superficie, tienda, usuario, desde } = vuelta;
  const como = await comoTermino(vuelta, { vicino, navegador }, parametros);
  const respuesta = aListo(clave);
  respuesta.cookies.set(cookieDeFinal(clave, { red, superficie, tienda, usuario, desde, como }));
  // Sin nada que confirmar tampoco hay qué cancelar. Si lo hay, la cookie dura lo mismo que el final.
  const suya = cookieDeNavegador(clave, navegador);
  respuesta.cookies.set(como.que === "por_confirmar" ? suya : sinCookie(suya));
  return respuesta;
}
