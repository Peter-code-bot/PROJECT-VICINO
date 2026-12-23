"use server";

/**
 * Lo que «Mis redes» le pide al servidor para conectar una cuenta: empezar, ver lo que
 * volvió de Meta y confirmarlo. La tienda sale siempre de la sesión, y el comprobante
 * solo le sirve a la tienda que empezó. Apagada la bandera, no existen.
 */
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { z } from "zod";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { huellaDePase } from "@/lib/redes/cofre";
import { origenDelViaje } from "@/lib/redes/dominio-del-viaje";
import { REDES_CONECTABLES, type ConexionDeRed } from "@/lib/redes/estados-de-conexion";
import { RE_PASE, cookieDeInicio } from "@/lib/redes/pases-del-viaje";
import { NO_LA_ENCONTRAMOS, empezarViaje, terminarViaje, verConexionPorConfirmar, type ConexionPorConfirmar, type Superficie } from "@/lib/redes/viaje";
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

/** Conecta esa cuenta a la tienda de la sesión. */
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
  const suya = vista.cuentas.find(({ id }) => id === pedido.data.cuenta);
  // Sin todos los permisos, el canje con Meta no llega hasta aquí.
  return { conexion: { red: vista.red, estado: "conectando", cuenta: suya?.nombre ?? null, permisos: ["ver_cuenta", "mensajes"] } };
}
