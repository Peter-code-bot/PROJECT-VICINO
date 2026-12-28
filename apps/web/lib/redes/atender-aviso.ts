import "server-only";

/**
 * Lo que comparten las dos direcciones a las que Meta avisa de una persona: «desautorizar» (le
 * quitó el permiso a VICINO) y «borrado» (pide que se borre lo suyo).
 *
 * No miran las banderas de «Mis redes». Quien ya conectó algo puede quitarlo aunque se apague, y
 * Meta puede probar la dirección antes de aprobar la app. Lo que las cierra es la firma: sin una
 * hecha con el App Secret no se toca la base.
 *
 * De quién es el aviso va a la base y a ningún otro lado: ni a Sentry, ni a la consola, ni en lo
 * que se contesta.
 */
import * as Sentry from "@sentry/nextjs";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { cubetaPorIp } from "@/lib/cubeta-ip";
import { check, getClientIp, webhookMetaRateLimit } from "@/lib/rate-limit";
import { leerAvisoFirmado } from "./aviso-firmado";
import { secretoAppMeta } from "./config";

/** Un aviso mide unos cientos. */
const TOPE_DE_BYTES = 8 * 1024;

const json = (cuerpo: object, status = 200): NextResponse => NextResponse.json(cuerpo, { status, headers: { "Cache-Control": "no-store" } });

/** El signed_request del formulario, normal o con partes. Null: no viene, no es texto o viene más de uno. */
async function pedidoDe(cuerpo: string, tipo: string | null): Promise<string | null> {
  try {
    const formulario = await new Response(cuerpo, { headers: { "content-type": tipo ?? "" } }).formData();
    const [pedido, ...otros] = formulario.getAll("signed_request");
    return typeof pedido === "string" && otros.length === 0 ? pedido : null;
  } catch {
    return null;
  }
}

export interface AvisoDeMeta<T> {
  que: "desautorizar" | "borrado";
  enLaBase: (deQuien: { p_usuario_meta_id: string; p_firmada_at: string }) => PromiseLike<PostgrestSingleResponse<T>>;
  /** Lo que se le contesta a Meta. Null: lo que dijo la base no es lo que se esperaba. */
  contestar: (dijo: T) => object | null;
}

export async function atenderAviso<T>(request: Request, { que, enLaBase, contestar }: AvisoDeMeta<T>): Promise<NextResponse> {
  const reportar = (codigo: string): void => {
    Sentry.captureException(new Error("Falló un aviso de Meta sobre una persona"), { tags: { route: `redes/meta/${que}`, codigo } });
  };

  const freno = await check(webhookMetaRateLimit, cubetaPorIp("meta-aviso", getClientIp(request.headers)));
  if (!freno.success) return json({ error: "Demasiadas solicitudes" }, 429);
  const secreto = secretoAppMeta();
  if (!secreto) {
    reportar("sin_secreto");
    return json({ error: "Sin configurar" }, 503);
  }

  if (Number(request.headers.get("content-length") ?? "0") > TOPE_DE_BYTES) return json({ error: "Cuerpo demasiado grande" }, 413);
  const cuerpo = await request.text();
  if (Buffer.byteLength(cuerpo, "utf8") > TOPE_DE_BYTES) return json({ error: "Cuerpo demasiado grande" }, 413);
  const aviso = leerAvisoFirmado((await pedidoDe(cuerpo, request.headers.get("content-type"))) ?? "", secreto);
  if (typeof aviso === "string") {
    // Sin firma lo pudo mandar cualquiera. Con ella es Meta, y algo cambió.
    if (aviso === "forma_inesperada") reportar(aviso);
    return json({ error: "Aviso no válido" }, 400);
  }

  try {
    const { data, error } = await enLaBase({ p_usuario_meta_id: aviso.usuario, p_firmada_at: aviso.firmadoAt.toISOString() });
    const respuesta = error ? null : contestar(data);
    if (respuesta) return json(respuesta);
    // El texto del error no: puede copiar la fila.
    reportar(error ? error.code || "sin_respuesta" : "forma_inesperada");
  } catch (error) {
    reportar(error instanceof Error ? error.name : "desconocido");
  }
  return json({ error: "Error interno" }, 500);
}
