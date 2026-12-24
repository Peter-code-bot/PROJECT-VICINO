import "server-only";

/**
 * El `signed_request` con el que Meta avisa que alguien le quitó el permiso a VICINO, o que
 * pide que se borre lo suyo.
 *
 * Es «firma.datos», los dos en base64url. La firma es el HMAC-SHA256 del texto de los datos
 * tal como llega, con el App Secret, y los datos son un JSON: primero se comprueba la firma y
 * hasta después se lee.
 *
 * Fuentes (developers.facebook.com, consultadas el 24-dic-2026):
 * docs/reference/login/signed-request y
 * docs/development/create-an-app/app-dashboard/data-deletion-callback. No dicen si el
 * base64url trae sus «=» del final: vale de las dos formas. Tampoco qué hacer con `expires`,
 * y no se mira: un aviso cuenta hasta la hora en que se firmó, y repetido no quita nada más.
 */
import { createHmac } from "node:crypto";
import { z } from "zod";
import { igualesEnTiempoConstante } from "@/lib/whatsapp/firma";
import { RE_ID_DE_META } from "./config";

export interface AvisoFirmado {
  /** Quién es para esta app de Meta. Es un dato personal: va a la base y a ningún otro lado. */
  usuario: string;
  firmadoAt: Date;
}

/** Una firma de 32 bytes son 43 letras. */
const RE_PEDIDO = /^([A-Za-z0-9_-]{43})=?\.([A-Za-z0-9_-]+={0,2})$/;
/** El año 2286. Más que esto son milisegundos, o no es una hora. */
const ULTIMO_SEGUNDO = 9_999_999_999;

const datosSchema = z.looseObject({
  algorithm: z.literal("HMAC-SHA256"),
  issued_at: z.number().int().positive().max(ULTIMO_SEGUNDO),
  // Solo como texto: como número ya habría perdido cifras, y sería otra persona.
  user_id: z.string().regex(RE_ID_DE_META),
});

function leerJson(texto: string): unknown {
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

/** `sin_firma`: no se sabe quién lo manda. `forma_inesperada`: es de Meta, y no trae lo que dice su documentación. */
export function leerAvisoFirmado(pedido: string, secreto: string): AvisoFirmado | "sin_firma" | "forma_inesperada" {
  const [, firma, datos] = RE_PEDIDO.exec(pedido) ?? [];
  if (firma === undefined || datos === undefined) return "sin_firma";
  if (!igualesEnTiempoConstante(firma, createHmac("sha256", secreto).update(datos).digest("base64url"))) return "sin_firma";
  const leidos = datosSchema.safeParse(leerJson(Buffer.from(datos, "base64url").toString("utf8")));
  if (!leidos.success) return "forma_inesperada";
  return { usuario: leidos.data.user_id, firmadoAt: new Date(leidos.data.issued_at * 1000) };
}
