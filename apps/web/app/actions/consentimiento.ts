"use server";

import { headers } from "next/headers";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { textoVigente } from "@/lib/legal/vigentes";
import { enforce, writeRateLimit } from "@/lib/rate-limit";

/**
 * Deja constancia del consentimiento expreso para tratar datos biometricos.
 *
 * La selfie de verificacion es dato biometrico y por tanto SENSIBLE bajo la
 * LFPDPPP. El articulo 8 exige consentimiento EXPRESO y por escrito para datos
 * sensibles, no el tacito que basta para el resto. Una casilla sin registro no
 * acredita nada: si manana alguien pregunta, hace falta poder decir quien,
 * cuando y que version del Aviso acepto.
 *
 * `versionLeida` es la que enseno la pantalla, y no se le cree a ciegas: se
 * guarda solo si es la que vale hoy. Si el Aviso cambio con la pantalla abierta,
 * se le pide recargar, porque lo que leyo ya no es lo que consentiria.
 *
 * La fecha tampoco: la pone el servidor con NOW() dentro del RPC. Un
 * consentimiento cuya fecha la escribe quien consiente no acredita gran cosa.
 */
export async function registrarConsentimientoBiometrico(versionLeida: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "No autenticado" };

  // Misma cubeta `write:` que el resto de escrituras, NO un identificador
  // propio: en Upstash la clave es prefijo + identificador, asi que inventar
  // uno nuevo aqui no compartiria cuota, abriria una paralela y subiria el
  // techo real por usuario sin que nadie lo decidiera. Es el fallo que ya
  // tiene `follow:`.
  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const { version } = await textoVigente(supabase, "aviso");
  if (versionLeida !== version) return { error: "El Aviso de Privacidad cambió. Recarga la página para leer el actual." };

  const h = await headers();
  // x-forwarded-for puede traer varias IP separadas por coma; la primera es la
  // del cliente. Si no hay nada utilizable no se manda: la IP es un dato de
  // apoyo, no la prueba. La prueba es la fila y su fecha.
  //
  // "No mandarla" es `undefined`, no `null`. El RPC declara p_user_agent y p_ip
  // con DEFAULT NULL, asi que omitir el parametro es la forma que la propia
  // funcion ofrece para decir "no hay dato": la clave no viaja en el cuerpo y
  // es Postgres quien pone el NULL. La fila queda igual que antes.
  const ip =
    (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ||
    h.get("x-real-ip") ||
    undefined;

  const { data, error } = await supabase.rpc("registrar_consentimiento_biometrico", {
    p_aviso_version: version,
    p_user_agent: h.get("user-agent") ?? undefined,
    p_ip: ip,
  });

  if (error) {
    // Esto no puede fallar en silencio: sin la fila, la subida siguiente se
    // rechaza y el usuario no entenderia por que.
    Sentry.captureException(error, {
      tags: { action: "registrarConsentimientoBiometrico" },
    });
    return { error: "No se pudo registrar tu consentimiento. Intenta de nuevo." };
  }

  // El `as string` que habia aqui no acreditaba nada: la respuesta del cliente
  // trae `data` nullable por construccion (la union data/error se pierde al
  // desestructurar) y el unico consumidor —el checkbox de verificacion— ni
  // siquiera lee el id, solo mira `error`. Se devuelve tal cual lo da el RPC.
  return { success: true as const, id: data };
}
