import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { rutaParaTerminarBaja } from "@/lib/auth/identidad-reciente";
import { segundosDeEspera } from "@/lib/auth/otp-formato";
import { checkStrict, otpResendRateLimit } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const peticionDeCodigo = z.object({ userId: z.string().uuid() });

const SIN_ENVIAR = "No pudimos enviarte el código. Confirma de otra forma o inténtalo más tarde.";

const responder = (status: number, code: string, error: string, extra: { segundos?: number } = {}): NextResponse =>
  NextResponse.json({ error, code, ...extra }, { status });

/**
 * Manda a la cuenta de la sesion el codigo para confirmar su baja.
 *
 * El correo sale de la sesion, nunca de la peticion: esta ruta no sirve para
 * escribirle a otra persona. El codigo se comprueba en POST /api/account/delete.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const peticion = peticionDeCodigo.safeParse(await request.json().catch(() => null));
    if (!peticion.success) return responder(400, "invalido", "No pudimos preparar tu código. Recarga la página.");

    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return responder(401, "sin_sesion", "Sesión inválida. Inicia sesión nuevamente.");
    if (peticion.data.userId !== user.id) {
      return responder(409, "cuenta_distinta", "Tu sesión cambió a otra cuenta. Recarga la página para ver con cuál estás.");
    }
    if (!user.email) return responder(409, "sin_correo", "Tu cuenta no tiene un correo al que enviarte un código.");

    const envios = await checkStrict(otpResendRateLimit, `baja:${user.id}`);
    if (envios === "tope") {
      return responder(429, "limite", "Ya te enviamos varios códigos. Espera una hora o confirma de otra forma.");
    }
    // Sin tope no se manda: los correos de la hora son de todos, y sin el
    // tampoco se podria comprobar el codigo (POST /api/account/delete).
    if (envios === "sin_freno") {
      Sentry.captureException(new Error("El tope de codigos de la baja no contesta"), {
        tags: { route: "account/delete/codigo", step: "tope" },
      });
      return responder(503, "sin_enviar", SIN_ENVIAR);
    }

    // El correo trae solo el codigo. El regreso queda por si la plantilla del
    // panel volviera a llevar un enlace: abrirlo en este navegador tambien
    // identifica, y nadie se queda sin poder terminar.
    const regreso = new URL("/auth/callback-server", process.env.NEXT_PUBLIC_SITE_URL ?? request.url);
    regreso.searchParams.set("next", rutaParaTerminarBaja(user.id));
    const { error } = await supabase.auth.signInWithOtp({
      email: user.email,
      options: { shouldCreateUser: false, emailRedirectTo: regreso.toString() },
    });
    if (!error) return NextResponse.json({ success: true });

    const segundos = segundosDeEspera(error.message);
    if (error.status === 429 && segundos !== undefined) {
      return responder(429, "espera", `Espera ${segundos} segundos para pedir otro código.`, { segundos });
    }
    // De aqui para abajo no es cosa de esta persona: o se acabaron los correos
    // del proyecto o el envio falla para todos.
    Sentry.captureException(error, {
      level: error.status === 429 ? "warning" : "error",
      tags: { route: "account/delete/codigo", status: String(error.status ?? ""), code: error.code ?? "sin_codigo" },
    });
    return error.status === 429
      ? responder(429, "limite", "Ahora no podemos enviar más correos. Confirma de otra forma o inténtalo en una hora.")
      : responder(502, "sin_enviar", SIN_ENVIAR);
  } catch (err: unknown) {
    Sentry.captureException(err, { tags: { route: "account/delete/codigo", step: "catch_final" } });
    return responder(500, "error", "Error interno del servidor.");
  }
}
