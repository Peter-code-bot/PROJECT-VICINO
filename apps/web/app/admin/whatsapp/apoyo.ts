/**
 * Lo que comparten las acciones de /admin/whatsapp y /admin/redes: quien puede
 * usarlas, a que negocio se le conecta una cuenta y como se explica un error de la
 * base. Cada RPC vuelve a comprobar el rol admin dentro de la transaccion.
 */
import "server-only";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";

import { comprobarClaveDeSeguridad } from "@/lib/admin/clave-de-seguridad";
import { requireAdmin } from "@/lib/auth/require-admin";
import { enforce, writeRateLimit } from "@/lib/rate-limit";

export interface EstadoConexion {
  ok: boolean;
  mensaje: string | null;
}

type Fallo = { ok: false; mensaje: string };
type Supabase = Awaited<ReturnType<typeof requireAdmin>>["supabase"];

const SOLO_ADMIN = "Solo un administrador puede hacer esto.";

/** Lo que escribio quien administra, y para que: queda en audit_log si se equivoca. */
export interface ConClave {
  clave: unknown;
  accion: string;
}

/** `conClave`: lo que ademas pide la clave de seguridad del panel. Va antes que la cuota, como en los roles y las suspensiones. */
export async function sesionDeAdmin(conClave?: ConClave): Promise<{ ok: true; supabase: Supabase; quien: string } | Fallo> {
  let sesion: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    sesion = await requireAdmin();
  } catch {
    return { ok: false, mensaje: SOLO_ADMIN };
  }
  const { supabase, user: { id: quien } } = sesion;
  if (conClave) {
    const { clave, accion } = conClave;
    const buena = await comprobarClaveDeSeguridad(quien, typeof clave === "string" ? clave : null, { supabase, accion });
    if (!buena.ok) return { ok: false, mensaje: buena.error };
  }
  const freno = await enforce(writeRateLimit, `write:${quien}`);
  return freno.ok ? { ok: true, supabase, quien } : { ok: false, mensaje: freno.error };
}

/** Codigos cuyos mensajes escribimos nosotros en SQL (RAISE con texto para la persona). */
const CODIGOS_CON_MENSAJE_PROPIO = new Set(["22023", "23505"]);

export function traducirError(error: { code?: string; message?: string }, accion: string): string {
  if (error.code === "42501") return SOLO_ADMIN;
  // Un 23505 nativo de Postgres ("duplicate key value violates...") no es nuestro.
  if (error.code && CODIGOS_CON_MENSAJE_PROPIO.has(error.code) && error.message && !/duplicate key|violates/i.test(error.message)) {
    return error.message;
  }
  Sentry.captureException(error, { tags: { action: accion } });
  return "No se pudo completar. Intenta de nuevo.";
}

export const usuarioDeNegocio = z
  .string()
  .trim()
  .min(1, "Escribe el usuario del negocio (su @ en VICINO).")
  .max(64)
  .transform((v) => v.replace(/^@/, ""))
  .pipe(z.string().regex(/^[A-Za-z0-9_]{3,30}$/, "El usuario solo lleva letras, números y guion bajo (3 a 30)."));

export async function buscarNegocio(supabase: Supabase, username: string, accion: string): Promise<{ ok: true; id: string; nombre: string } | Fallo> {
  // El username se guarda con la caja que escribio la persona y es unico por
  // lower(username): se busca sin distinguir mayusculas. El valor ya paso el
  // regex (sin % ni _ sueltos... el _ es comodin de ilike, se escapa).
  const patron = username.replace(/[\\%_]/g, (c) => `\\${c}`);
  const { data: perfil, error } = await supabase
    .from("profiles")
    .select("id, es_vendedor, nombre_negocio, username")
    .ilike("username", patron)
    .maybeSingle();
  if (error) return { ok: false, mensaje: traducirError(error, accion) };
  if (!perfil) return { ok: false, mensaje: `No hay ningún perfil con el usuario @${username}.` };
  if (!perfil.es_vendedor) return { ok: false, mensaje: "Ese perfil no tiene el modo vendedor activo." };
  return { ok: true, id: perfil.id, nombre: perfil.nombre_negocio ?? `@${perfil.username ?? username}` };
}
