"use server";

/**
 * Lo que «Mis redes» le pide al servidor: empezar una conexión, ver lo que volvió de Meta,
 * confirmarlo y volver a comprobar una cuenta. La tienda sale siempre de la sesión, y el
 * comprobante solo le sirve a la tienda que empezó. Apagada la bandera, no existen.
 */
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { z } from "zod";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { huellaDePase } from "@/lib/redes/cofre";
import { conexionDe, leerCanales, type CanalDeMeta } from "@/lib/redes/conexiones";
import { origenDelViaje } from "@/lib/redes/dominio-del-viaje";
import { finalSinConectar } from "@/lib/redes/finales-del-viaje";
import { NOMBRE_DE_RED, REDES_CONECTABLES, todaviaNoSePuede, type ConexionDeRed } from "@/lib/redes/estados-de-conexion";
import { esDelEquipo } from "@/lib/redes/llave-de-canal";
import { RE_PASE, cookieDeInicio } from "@/lib/redes/pases-del-viaje";
import { prenderAvisos } from "@/lib/redes/prender-avisos";
import type { Red } from "@/lib/redes/presentacion";
import { NO_LA_ENCONTRAMOS, empezarViaje, reportarPaso, terminarViaje, verConexionPorConfirmar, type ConexionPorConfirmar, type Superficie } from "@/lib/redes/viaje";
import { createClient } from "@/lib/supabase/server";

/**
 * `vencida`: ese comprobante ya no sirve, y repetir no lo arregla. `enDuda`: la cuenta
 * pudo quedar conectada.
 */
type ConError = { error: string; vencida?: true; enDuda?: true };

const redSchema = z.enum(REDES_CONECTABLES);
const comprobanteSchema = z.string().regex(RE_PASE);
/** Un id de Meta: solo cifras. */
const cuentaSchema = z.string().regex(/^[0-9]{1,30}$/);
/** Lo que capacitor.config.ts agrega al navegador de la app. */
const DE_LA_APP = /VICINO-(?:Android|iOS)/;
const ESTA_PANTALLA = "/vender/redes";

type Quien = { supabase: Awaited<ReturnType<typeof createClient>>; user: User };

async function quienPide(): Promise<Quien | ConError> {
  if (!CONECTAR_REDES_ACTIVO) notFound();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Necesitas iniciar sesión." };
  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  return freno.ok ? { supabase, user } : { error: freno.error };
}

/** Abre un intento y dice a dónde ir. Dónde empezó lo decide el servidor: ahí se regresa. */
export async function empezarConexion(red: unknown): Promise<{ irA: string } | ConError> {
  const quien = await quienPide();
  if ("error" in quien) return quien;
  const pedida = redSchema.safeParse(red);
  if (!pedida.success) return { error: "Esa red no se puede conectar." };

  const cabeceras = await headers();
  const host = cabeceras.get("host");
  const origen = origenDelViaje(host);
  if (!origen) return { error: "Aquí no se puede conectar una red. Hazlo en vicinomarket.com." };
  const superficie: Superficie = DE_LA_APP.test(cabeceras.get("user-agent") ?? "") ? "app" : "web";

  const viaje = await empezarViaje(quien.user, { red: pedida.data, superficie });
  if ("error" in viaje) return viaje;
  if (viaje.inicio !== null) (await cookies()).set(cookieDeInicio(huellaDePase(viaje.boleto), viaje.inicio, host));
  return { irA: `${origen}/conectar/${pedida.data}#boleto=${viaje.boleto}` };
}

/** Las cuentas que la persona compartió en Meta, para elegir una. */
export async function verConexion(comprobante: unknown): Promise<ConexionPorConfirmar | ConError> {
  const quien = await quienPide();
  if ("error" in quien) return quien;
  const pase = comprobanteSchema.safeParse(comprobante);
  const vista = pase.success ? await verConexionPorConfirmar(quien.supabase, pase.data) : "no_vale";
  if (vista === "sin_base") return { error: "No pudimos leer tu conexión. Inténtalo de nuevo en un momento." };
  return vista === "no_vale" ? { error: NO_LA_ENCONTRAMOS, vencida: true } : vista;
}

/**
 * El último paso: que Meta empiece a mandar los mensajes de la cuenta que la tienda tiene en
 * esa red. Dice cómo quedó; con un error, sigue como estaba y se puede repetir.
 */
async function ponerAlDia({ supabase, user }: Quien, red: Red): Promise<{ conexion: ConexionDeRed } | { error: string }> {
  const NO_SE_PUDO = { error: `No pudimos comprobar ${NOMBRE_DE_RED[red]}. Inténtalo de nuevo en un momento.` };
  let suya: CanalDeMeta | undefined;
  try {
    suya = (await leerCanales(supabase, user.id)).find(({ plataforma }) => plataforma === red);
  } catch (error) {
    reportarPaso("comprobar", (error as { code?: string }).code || "sin_respuesta");
    return NO_SE_PUDO;
  }
  // La quitaron con esta pantalla abierta.
  if (!suya) return { conexion: { red, estado: "no_conectado", cuenta: null, permisos: [] } };
  if (suya.conexion === "desconectada") return { conexion: conexionDe(suya) };
  if (esDelEquipo(suya)) return { error: "Esta cuenta la conectó el equipo de VICINO. Si algo no funciona, escríbenos." };

  const quedo = await prenderAvisos({ id: suya.id, pagina: suya.pagina_id }, red, user.id);
  if (quedo === "fallo") return NO_SE_PUDO;
  if (quedo === "sin_respuesta") return { error: "Meta no contestó. Inténtalo de nuevo en un momento." };
  if (quedo === "cuenta_personal") {
    const { titulo, texto } = finalSinConectar(quedo, red);
    return { conexion: { ...conexionDe({ ...suya, conexion: "reconectar" }), aviso: `${titulo}. ${texto}` } };
  }
  return { conexion: conexionDe({ ...suya, conexion: quedo }) };
}

/** Conecta esa cuenta a la tienda de la sesión, y pide sus mensajes. */
export async function confirmarConexion(comprobante: unknown, cuenta: unknown): Promise<{ conexion: ConexionDeRed } | ConError> {
  const quien = await quienPide();
  if ("error" in quien) return quien;
  const pedido = z.object({ comprobante: comprobanteSchema, cuenta: cuentaSchema }).safeParse({ comprobante, cuenta });
  if (!pedido.success) return { error: NO_LA_ENCONTRAMOS };

  // Se lee antes porque al confirmarla deja de estar pendiente. Si no vale, lo explica el paso de abajo.
  const vista = await verConexionPorConfirmar(quien.supabase, pedido.data.comprobante);
  if (vista === "sin_base") return { error: "No pudimos confirmar tu conexión. Inténtalo de nuevo en un momento." };
  const falla = await terminarViaje(quien.user, pedido.data);
  if (falla === "sin_base") return { error: "No sabemos si se conectó. Inténtalo de nuevo en un momento.", enDuda: true };
  if (falla !== null) return { error: falla.rechazo };
  if (vista === "no_vale") return { error: NO_LA_ENCONTRAMOS };
  // Ya es suya. Si lo que falta no se pudo, se queda «Conectando…», con su Reintentar.
  const quedo = vista.red === "whatsapp" ? null : await ponerAlDia(quien, vista.red);
  revalidatePath(ESTA_PANTALLA);
  if (quedo && "conexion" in quedo) return quedo;
  const suya = vista.cuentas.find(({ id }) => id === pedido.data.cuenta);
  // Sin todos los permisos, el canje con Meta no llega hasta aquí.
  return { conexion: { red: vista.red, estado: "conectando", cuenta: suya?.nombre ?? null, permisos: ["ver_cuenta", "mensajes"] } };
}

/** «Reintentar» y «Comprobar de nuevo». */
export async function comprobarConexion(red: unknown): Promise<{ conexion: ConexionDeRed } | ConError> {
  const quien = await quienPide();
  if ("error" in quien) return quien;
  const pedida = redSchema.safeParse(red);
  if (!pedida.success) return { error: "Esa red no se puede comprobar." };
  if (pedida.data === "whatsapp") return { error: todaviaNoSePuede(pedida.data) };
  const quedo = await ponerAlDia(quien, pedida.data);
  if ("conexion" in quedo) revalidatePath(ESTA_PANTALLA);
  return quedo;
}
