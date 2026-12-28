"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { COOKIE_AGREGANDO_CUENTA, estaAgregandoCuenta } from "@/lib/cuentas/agregando-cuenta";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ResultadoRegistro } from "@/lib/auth/registro-resultado";
import { reservarRegistro } from "@/lib/auth/registro-exclusivo";
import { traducirError } from "@/lib/errores/traducir";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { faltaElCodigo, rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import { z } from "zod";
import { usuarioEnRecuperacion, usuarioOInvitado } from "@/lib/session-auth";
import { signUpSchema } from "@vicino/shared";
import {
  LARGO_CODIGO,
  normalizarCorreo,
  seAcaboElCupoDeCorreos,
  segundosDeEspera,
  SIN_CUPO_DE_CORREOS,
  soloDigitos,
  type ResultadoOtp,
} from "@/lib/auth/otp-formato";
import { cubetaPorCorreo } from "@/lib/cubeta-ip";
import { frenoEnMemoria } from "@/lib/freno-en-memoria";
import {
  authRateLimit,
  enforce,
  enforceStrict,
  entrarIpRateLimit,
  GASTO_DE_EXISTENTE,
  getClientIp,
  otpResendIpRateLimit,
  otpResendRateLimit,
  otpVerifyIpRateLimit,
  otpVerifyRateLimit,
  recuperarIpRateLimit,
  recuperarRateLimit,
  registroIpRateLimit,
} from "@/lib/rate-limit";

// Auth-page forms (login, register, forgot-password) submit through these
// server actions instead of calling supabase.auth.* directly from the
// browser. The earlier middleware-only tier was bypassable: the supabase
// client opens a direct connection to *.supabase.co/auth/v1/* and never
// hits Next.js, so a rate limit on /login page loads protects nothing.
// Routing the credential submission through a server action puts our
// throttle in front of every actual attempt.

// CUBETAS PROPIAS POR ACCION. En Upstash la clave es prefijo + identificador: si
// entrar, registrarse y recuperar compartieran la suya, quien falla cinco veces
// la contrasena NO PODRIA pedir recuperacion — que es exactamente lo que la
// pantalla le va a sugerir a continuacion.
//
// Cada una cuenta dos veces: por red, holgado, porque por una misma IP sale mucha
// gente (CGNAT movil, una escuela, un tianguis), y por correo, estrecho. El
// correo va resumido (cubetaPorCorreo), nunca en claro. Los numeros y su porque
// estan en lib/rate-limit.ts.

/** Al crear la cuenta y al recuperar la contraseña se dice igual. */
const CONTRASENA_DEBIL = "Esa contraseña es muy débil. Prueba con una más larga.";

type AlTope = { error: string; segundos?: number };

/** Los minutos que faltan, hacia arriba; si el contador no lo dijo, `siNo`. */
function espera({ segundos }: AlTope, siNo: string): string {
  if (!segundos) return siNo;
  const minutos = Math.ceil(segundos / 60);
  return minutos === 1 ? "1 minuto" : `${minutos} minutos`;
}

function textoDeTope(tope: AlTope): string {
  const falta = espera(tope, "");
  return falta ? `Demasiados intentos. Espera ${falta} e intenta de nuevo.` : tope.error;
}

export async function signInWithPassword(email: string, password: string) {
  const parsed = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1) }).safeParse({ email, password });
  if (!parsed.success) return { error: "Revisa tu correo y contraseña." };
  const ip = getClientIp(await headers());
  // La cuenta primero: quien insiste con una no gasta el cupo de toda su red.
  const porCuenta = await enforce(authRateLimit, cubetaPorCorreo(`auth:login:${ip}`, parsed.data.email));
  const rate = porCuenta.ok ? await enforce(entrarIpRateLimit, `auth:login:${ip}`) : porCuenta;
  if (!rate.ok) return { error: textoDeTope(rate) };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: error.message, requiereConfirmacion: error.code === "email_not_confirmed" || error.message.toLowerCase().includes("email not confirmed") };
  return faltaElCodigo(data) ? { success: true, faltaCodigo: true } : { success: true };
}

/**
 * El registro se cierra ante la duda, y quien lo intenta solo lee que pruebe mas
 * tarde: si no lo decimos aqui, no se entera nadie. Sin nada de la persona.
 *
 * Agrupar no ahorra cuota, cada evento cuenta: por eso, ademas, uno cada diez
 * minutos por pieza y por proceso. En memoria, porque Upstash puede ser lo caido.
 */
const avisosDeRegistro = frenoEnMemoria({ tope: 1, ventanaMs: 10 * 60_000 });

function avisarRegistroDetenido(pieza: "contador" | "reserva" | "correo"): void {
  if (!avisosDeRegistro.permitir(`registro-detenido:${pieza}`)) return;
  Sentry.captureMessage(`[signUp] El registro con correo no pudo seguir: ${pieza}`, {
    level: "error",
    fingerprint: ["registro-detenido", pieza],
    tags: { action: "signUp", pieza },
  });
}

export async function signUp(email: string, password: string, fullName: string, next?: unknown): Promise<ResultadoRegistro> {
  // Antes de contar: un correo mal escrito no gasta el cupo de nadie.
  const parsed = signUpSchema.safeParse({ email, password, fullName });
  if (!parsed.success) return { estado: "error", error: parsed.error.issues[0]?.message ?? "Revisa los datos de registro.", invalidInput: true };

  // La red primero: quien ya llego a su tope no gasta el cupo de otros correos.
  const red = `auth:signup:${getClientIp(await headers())}`;
  const porIp = await enforceStrict(registroIpRateLimit, red);
  const rate = porIp.ok ? await enforceStrict(authRateLimit, cubetaPorCorreo("auth:signup", parsed.data.email)) : porIp;
  if (!rate.ok) {
    if (rate.sinFreno) avisarRegistroDetenido("contador");
    return { estado: "error", error: textoDeTope(rate) };
  }

  // El camino normal ahora es el codigo de 6 digitos, pero el correo sigue
  // llevando un enlace de respaldo (para quien lo abre en el ordenador, o para
  // quien cierra la app antes de escribirlo). Sin emailRedirectTo ese enlace
  // aterriza en site_url, o sea la portada, que no intercambia el code: GoTrue
  // confirma la cuenta pero la persona acaba en el home sin sesion, sin que
  // nada se lo explique. Apuntandolo a /auth/callback-server (que ya esta en la
  // lista de redirecciones permitidas del proyecto) el enlace ademas entra.
  const sitio = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";
  const supabase = await createClient({ registro: true });

  // Guarda de sesión activa en el servidor:
  // Comprueba getUser antes de intentar el alta para no sustituir una sesión
  // existente ni registrar usuarios encima de una sesión abierta.
  //
  // Excepcion: "agregar cuenta" (lib/cuentas/agregando-cuenta.ts). Con esa
  // cookie la persona PIDIO sustituir la sesion: la actual ya esta guardada en
  // la boveda del dispositivo y la nueva la pisa a proposito. Es la misma
  // excepcion que aplican el proxy y las paginas de /login y /register.
  let user;
  try {
    user = await usuarioOInvitado(supabase);
  } catch {
    return { estado: "error", error: "No pudimos comprobar tu sesión. Intenta de nuevo.", sessionUnavailable: true };
  }
  if (user && !estaAgregandoCuenta((await cookies()).get(COOKIE_AGREGANDO_CUENTA)?.value)) {
    return { estado: "autenticado", hasSession: true, alreadyLoggedIn: true };
  }

  const reserva = await reservarRegistro(parsed.data.email);
  if (!reserva || reserva === "ocupada") {
    if (!reserva) avisarRegistroDetenido("reserva");
    return { estado: "error", error: "No pudimos comprobar el correo ahora. Espera un momento e intenta de nuevo." };
  }
  let terminado = true;
  try {
    // Explicit disclosure approved on 2026-10-01, after throttling/reservation.
    // No account rows or metadata reach the client.
    try {
      const { data: existe, error: lookupError } = await createAdminClient().rpc("registration_email_exists", { p_email: parsed.data.email });
      if (lookupError || typeof existe !== "boolean") throw new Error("sin respuesta");
      if (existe) {
        await enforceStrict(registroIpRateLimit, red, GASTO_DE_EXISTENTE);
        return { estado: "existente", hasSession: false };
      }
    } catch {
      avisarRegistroDetenido("correo");
      return { estado: "error", error: "No pudimos comprobar el correo. Intenta de nuevo." };
    }

    if (!reserva.vigente()) {
      avisarRegistroDetenido("reserva");
      return { estado: "error", error: "No pudimos completar el registro. Espera un momento e intenta de nuevo." };
    }
    terminado = false;
    const { data, error } = await supabase.auth.signUp({
      email: parsed.data.email,
      password: parsed.data.password,
      options: {
        data: { full_name: parsed.data.fullName },
        emailRedirectTo: `${sitio}/auth/callback-server${destinoAutenticadoSeguro(next) === "/" ? "" : `?next=${encodeURIComponent(destinoAutenticadoSeguro(next))}`}`,
      },
    });
    if (error) {
      terminado = error.name !== "AuthRetryableFetchError" && Boolean(error.status);
      // Defensive handling for account creation outside VICINO's reservation.
      if (error.code === "user_already_exists" || error.code === "email_exists" || error.message.toLowerCase().includes("already registered")) return { estado: "existente", hasSession: false };
      if (error.code === "weak_password") return { estado: "error", error: CONTRASENA_DEBIL, invalidInput: true };
      console.error("[signUp] GoTrue error:", error.status, error.message);
      return { estado: "error", error: error.message };
    }
    if (data.session) { terminado = true; return { estado: "autenticado", hasSession: true }; }
    if (data.user?.identities?.length === 0) { terminado = true; return { estado: "existente", hasSession: false }; }
    if (!data.user || !Array.isArray(data.user.identities)) return { estado: "error", error: "No pudimos completar el registro. Intenta de nuevo." };
    terminado = true;
    return { estado: "verificacion_pendiente", hasSession: false };
  } catch {
    return { estado: "error", error: "No pudimos completar el registro. Espera un momento e intenta de nuevo." };
  } finally {
    if (terminado) await reserva.liberar();
  }
}

// ---------------------------------------------------------------------------
// Verificacion por codigo de 6 digitos
// ---------------------------------------------------------------------------
//
// Sustituye al enlace magico del correo de confirmacion. El motivo no es
// estetico: el enlace se abre en el navegador embebido del cliente de correo,
// que no tiene la cookie del verificador PKCE que se creo en la app, y el
// intercambio falla. app/auth/callback-server/route.ts existe casi entero para
// apanar ese caso. Un codigo que la persona escribe en la pantalla donde ya
// estaba no cruza ningun navegador, asi que ese fallo desaparece de raiz.
//
// El codigo lo genera, guarda, caduca y compara GoTrue. No se reimplementa
// aqui: comparar hashes en tiempo constante y caducar a los 10 minutos ya lo
// hace el servidor de Supabase, y una segunda implementacion solo anade una
// superficie mas donde equivocarse.

export async function verificarCodigo(email: string, codigo: string): Promise<ResultadoOtp> {
  const correo = normalizarCorreo(email);
  const digitos = soloDigitos(codigo);

  // Se valida ANTES de gastar cuota: seis casillas vacias no son un intento.
  if (!correo || digitos.length !== LARGO_CODIGO) {
    return { ok: false, motivo: "invalido", mensaje: "Escribe los 6 dígitos del código." };
  }

  const ip = getClientIp(await headers());
  const porCorreo = await enforce(otpVerifyRateLimit, cubetaPorCorreo("otp:v", correo));
  if (!porCorreo.ok) {
    return {
      ok: false,
      motivo: "limite",
      mensaje: `Demasiados intentos con este correo. Espera ${espera(porCorreo, "unos minutos")} y pide un código nuevo.`,
    };
  }
  const porIp = await enforce(otpVerifyIpRateLimit, `otp:vip:${ip}`);
  if (!porIp.ok) {
    return { ok: false, motivo: "limite", mensaje: `Demasiados intentos. Espera ${espera(porIp, "unos minutos")}.` };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    email: correo,
    token: digitos,
    type: "signup",
  });

  if (error) {
    const msg = error.message.toLowerCase();

    // GoTrue NO distingue los dos casos: para un digito mal escrito y para un
    // codigo caducado devuelve la misma cadena, "Token has expired or is
    // invalid". Asi que el mensaje tiene que cubrir los dos. Decir solo
    // "vencio" manda a pedir un codigo nuevo a quien solo se equivoco de
    // tecla, y encima le gasta uno de los cinco reenvios de la hora.
    if (msg.includes("expired") || msg.includes("invalid") || msg.includes("token")) {
      return {
        ok: false,
        motivo: msg.includes("expired") ? "vencido" : "invalido",
        mensaje: "Código incorrecto o vencido. Revísalo, o pide uno nuevo.",
      };
    }
    if (msg.includes("rate limit") || msg.includes("too many")) {
      return {
        ok: false,
        motivo: "limite",
        mensaje: "Demasiados intentos. Espera unos minutos e intenta de nuevo.",
      };
    }

    // Cualquier otra cosa es un fallo que no sabemos leer: al usuario un
    // mensaje honesto, a Sentry la causa literal.
    Sentry.captureException(error, {
      tags: { action: "verificarCodigo", status: String(error.status ?? "") },
    });
    return {
      ok: false,
      motivo: "desconocido",
      mensaje: "No pudimos verificar el código. Intenta de nuevo.",
    };
  }

  // verifyOtp puede devolver 200 sin sesion. Sin esta comprobacion la pantalla
  // celebraria y mandaria al home a alguien que sigue sin estar autenticado, y
  // el layout lo rebotaria a /login sin explicacion.
  if (!data.session) {
    Sentry.captureMessage("[verificarCodigo] verifyOtp sin sesión", {
      level: "error",
      tags: { action: "verificarCodigo" },
    });
    return {
      ok: false,
      motivo: "desconocido",
      mensaje: "No pudimos iniciar tu sesión. Intenta iniciar sesión con tu contraseña.",
    };
  }

  return { ok: true };
}

export async function reenviarCodigo(email: string): Promise<ResultadoOtp> {
  const correo = normalizarCorreo(email);
  if (!correo) {
    return { ok: false, motivo: "invalido", mensaje: "Falta el correo." };
  }

  const ip = getClientIp(await headers());
  const porCorreo = await enforce(otpResendRateLimit, cubetaPorCorreo("otp:r", correo));
  if (!porCorreo.ok) {
    return {
      ok: false,
      motivo: "limite",
      mensaje: `Has solicitado varios códigos para este correo. Espera ${espera(porCorreo, "una hora")} o escríbenos.`,
      segundos: porCorreo.segundos,
    };
  }
  const porIp = await enforce(otpResendIpRateLimit, `otp:rip:${ip}`);
  if (!porIp.ok) {
    return {
      ok: false,
      motivo: "limite",
      mensaje: `Demasiadas solicitudes. Espera ${espera(porIp, "un momento")}.`,
      segundos: porIp.segundos,
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resend({ type: "signup", email: correo });

  if (error) {
    const msg = error.message.toLowerCase();

    if (msg.includes("security purposes") || msg.includes("only request this after")) {
      return {
        ok: false,
        motivo: "espera",
        mensaje: "Espera unos segundos antes de pedir otro código.",
        segundos: segundosDeEspera(error.message),
      };
    }
    if (seAcaboElCupoDeCorreos(msg)) return { ok: false, motivo: "limite", mensaje: SIN_CUPO_DE_CORREOS };
    if (msg.includes("rate limit") || msg.includes("too many")) {
      return {
        ok: false,
        motivo: "limite",
        mensaje: "No pudimos enviar otro código ahora mismo. Intenta en unos minutos.",
      };
    }

    // Aqui cae, entre otras, "ya esta confirmado". NO se distingue en el
    // mensaje a proposito: responder distinto segun si el correo existe
    // convierte esta pantalla en un buscador de cuentas de VICINO.
    console.error("[reenviarCodigo] GoTrue error:", error.status, error.message);
    Sentry.captureException(error, {
      tags: { action: "reenviarCodigo", status: String(error.status ?? "") },
      level: "warning",
    });
    return {
      ok: false,
      motivo: "desconocido",
      mensaje: "No pudimos enviar otro código. Intenta en unos minutos.",
    };
  }

  return { ok: true };
}

export async function requestPasswordReset(email: string, redirectTo: string) {
  const parsed = z.string().trim().toLowerCase().email().safeParse(email);
  if (!parsed.success) return { error: "Escribe un correo válido." };
  const sitio = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";
  let callback;
  try {
    callback = new URL(redirectTo);
    if (callback.origin !== new URL(sitio).origin || callback.pathname !== "/auth/callback-server") throw new Error("invalid");
  } catch { return { error: "No pudimos preparar la recuperación. Intenta de nuevo." }; }
  const porIp = await enforce(recuperarIpRateLimit, `auth:reset:${getClientIp(await headers())}`);
  const rate = porIp.ok ? await enforce(recuperarRateLimit, cubetaPorCorreo("auth:reset", parsed.data)) : porIp;
  if (!rate.ok) return { error: textoDeTope(rate) };

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data, { redirectTo: callback.toString() });
  if (error) {
    // Un correo nuevo anula el anterior: a quien ya tiene uno no se le pide que lo repita.
    const generico = error.code === "over_email_send_rate_limit"
      ? "Todavía no podemos mandar otro enlace. Si te llegó uno que no has abierto, usa el más reciente; si no, espera un rato e intenta de nuevo."
      : "No pudimos enviar el enlace. Espera un momento e intenta de nuevo.";
    return { error: traducirError(error, generico, (e) => Sentry.captureException(e, { tags: { action: "requestPasswordReset" } })) };
  }
  return { success: true };
}

export async function cambiarPasswordRecuperada(password: string, next: unknown) {
  if (!z.string().min(6).safeParse(password).success) return { error: "La contraseña debe tener al menos 6 caracteres." };
  const supabase = await createClient();
  const user = await usuarioEnRecuperacion(supabase);
  if (!user) return { error: "El enlace venció. Solicita un nuevo enlace de recuperación." };
  const rate = await enforce(recuperarIpRateLimit, `auth:reset:${getClientIp(await headers())}`);
  if (!rate.ok) return { error: textoDeTope(rate) };
  const { error } = await supabase.auth.updateUser({ password });
  // Con segundo factor, Supabase pide verificarlo antes de cambiar la
  // contraseña, y el enlace del correo abre una sesión sin verificar. Al abrirlo
  // ya se pide el código; aquí llega quien se saltó esa pantalla.
  if (error?.code === "insufficient_aal") {
    return {
      error: "Tu cuenta tiene segundo factor. Escribe primero tu código y vuelve aquí a guardar la contraseña.",
      codigoEn: rutaDelCodigo(`/reset-password?next=${encodeURIComponent(destinoAutenticadoSeguro(next))}`),
    };
  }
  if (error?.code === "same_password") return { error: "Esa ya es tu contraseña. Escribe una distinta o entra con ella." };
  if (error?.code === "weak_password") return { error: CONTRASENA_DEBIL };
  if (error) return { error: "No pudimos cambiar tu contraseña. Intenta de nuevo." };
  return { success: true, destino: destinoAutenticadoSeguro(next) };
}

export async function signOut() {
  const supabase = await createClient();

  // Mismo motivo que en useLogout: el token de push es por dispositivo, asi que
  // si no se suelta al salir, las notificaciones de quien se va aterrizan en la
  // pantalla de quien entre despues en ese telefono. Va ANTES del signOut, que
  // es cuando todavia hay permiso para escribir en el perfil, y es best-effort:
  // que falle no puede impedir cerrar sesion.
  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    const { error: tokenError } = await supabase
      .from("profiles")
      .update({ fcm_token: null })
      .eq("id", user.id);
    if (tokenError) {
      Sentry.captureException(tokenError, {
        tags: { action: "signOut", step: "clear_fcm_token" },
        level: "warning",
      });
    }
  }

  const { error } = await supabase.auth.signOut();
  // auth-js sale de _signOut() ANTES de _removeSession() cuando el fallo no es
  // 401/403/404, asi que la cookie de sesion sobrevive. Redirigir igual mandaria
  // a /login a alguien que sigue autenticado, creyendo que cerro sesion.
  if (error) {
    Sentry.captureException(error, {
      tags: { action: "signOut" },
      contexts: { auth: { name: error.name, status: error.status ?? null } },
    });
    return { error: "No se pudo cerrar tu sesión. Revisa tu conexión e inténtalo de nuevo." };
  }
  redirect("/login");
}
