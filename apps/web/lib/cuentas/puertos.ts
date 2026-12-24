"use client";

/**
 * Los puertos REALES de lib/cuentas: los de cambio.ts, el candado por cuenta,
 * la revocacion de una cuenta guardada y el llavero. Son el cliente de
 * Supabase de la app, la boveda, la marca de cambio en curso, navigator.locks
 * y Sentry.
 *
 * Separado de cambio.ts, revocar-guardada.ts y llavero.ts para que esos
 * modulos se puedan probar con node:test sin navegador ni red. Aqui no hay
 * logica, solo cables.
 *
 * Las llamadas de auth del cliente principal van con tope (lib/auth/con-tope):
 * fetchConLimite no acota /auth/v1/* y un socket parado en un movil tarda
 * minutos en morir. El tope no cancela la peticion: si un setSession cuaja
 * despues del plazo, la cookie cambia igual y session-data-provider, ya sin
 * marca, recarga con la cuenta nueva. Es el estado real, solo que mas tarde.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { bandejaUnificadaActiva } from "@/lib/chat/bandeja-unificada";
import { borrarPistasDeCuenta } from "@/lib/chat/pista-de-cuenta";
import { reportarError } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";
import { fetchConLimite } from "@/lib/supabase/fetch-con-limite";
import type { Database } from "@/types/database.types";
import { conTope } from "@/lib/auth/con-tope";
import { crearCandado, gestorDeLocks, type Candado, type CausaDelRespaldo } from "./candado";
import { crearClienteDeCuenta, crearRegistroDeClientes } from "./cliente-de-cuenta";
import { actualizarTokens, bovedaDelRegistro, buscarCuenta, guardarCuenta, quitarCuenta, type Cuenta } from "./boveda";
import { desmarcarCambioEnCurso, hayCambioEnCursoEnAlgunaPestana, marcarCambioEnCurso } from "./cambio-en-curso";
import type { PuertoCambio } from "./cambio";
import { crearLlavero, type Llavero } from "./llavero";
import { revocarConCandado, type ResultadoRevocarGuardada } from "./revocar-guardada";
import { probarSesion, refrescarSesion, revocarSesion, type ResultadoRevocar } from "./sesion-aislada";

export function reportarCuentas(paso: string, error: unknown, nivel: "warning" | "error" = "error"): void {
  // Solo el paso y la clase del error: por aqui no pasa ningun token.
  const estado = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  try {
    reportarError(error, {
      level: nivel,
      tags: { modulo: "cuentas", paso },
      contexts: { auth: { status: typeof estado === "number" ? estado : null } },
    });
  } catch {
    // Reportar nunca cambia lo que recibe quien llama: un SDK que lanza se calla.
  }
}

/** Un paso y un mensaje fijos por causa del respaldo: ningun id ni token. */
const AVISO_DEL_RESPALDO: Record<CausaDelRespaldo, { paso: string; mensaje: string }> = {
  sin_locks: { paso: "candado_sin_locks", mensaje: "navigator.locks no disponible" },
  rechazo: { paso: "candado_rechazo", mensaje: "navigator.locks rechazo la peticion" },
};
const avisadasPorCausa = new Set<CausaDelRespaldo>();

/** Candado exclusivo por cuenta sobre navigator.locks (respaldo por pestana si no existe o rechaza). */
export const conCandadoDeCuenta: Candado = crearCandado({
  locks: () => (typeof navigator === "undefined" || !navigator.locks ? null : gestorDeLocks(navigator.locks)),
  avisarSinLocks: (causa) => {
    if (avisadasPorCausa.has(causa)) return;
    avisadasPorCausa.add(causa);
    const { paso, mensaje } = AVISO_DEL_RESPALDO[causa];
    reportarCuentas(paso, new Error(mensaje), "warning");
  },
});

/**
 * Revoca la sesion guardada de `cuenta` (Quitar y Salir de todas) con su
 * candado y su entrada releida dentro, y guarda los tokens rotados. Revocada,
 * la saca de la boveda antes de soltar el candado (revocar-guardada.ts).
 */
export function revocarCuentaGuardada(cuenta: Cuenta): Promise<ResultadoRevocarGuardada> {
  return revocarConCandado(cuenta, {
    candado: conCandadoDeCuenta,
    buscar: buscarCuenta,
    revocar: (tokens, alRotar) => revocarSesion(tokens, alRotar),
    actualizarTokens,
    guardar: guardarCuenta,
    quitar: quitarCuenta,
    olvidarPistas: borrarPistasDeCuenta,
  });
}

/**
 * Cierra en todos los dispositivos, con sus propios tokens, una cuenta que ya
 * salio de la boveda: "Cerrar sesion" sin cookie (cierre.ts). Sin candado ni
 * `alRotar`: los de revocarCuentaGuardada la volverian a guardar.
 */
export function cerrarCuentaGuardada({ accessToken, refreshToken }: Cuenta): Promise<ResultadoRevocar> {
  return conTope(revocarSesion({ accessToken, refreshToken }, undefined, undefined, "global"));
}

let llavero: Llavero | null = null;

/**
 * El llavero de esta pestaña, con los puertos reales. Uno solo por pestaña:
 * el vuelo unico y la espera de reintento viven en su memoria, y con dos cada
 * uno haria cola en el candado y volveria a la red por su lado.
 */
export function llaveroDelTelefono(): Llavero {
  llavero ??= crearLlavero({
    ahora: () => Date.now(),
    leer: buscarCuenta,
    guardarTokens: actualizarTokens,
    quitar: quitarCuenta,
    async cuentaActiva() {
      // Mismo criterio que sesionActual en hooks/use-logout.ts: un error de
      // getSession llega con session null y no es "sin sesion", es "no se sabe".
      const { data, error } = await conTope(createClient().auth.getSession());
      if (error) throw error;
      return data.session?.user.id ?? null;
    },
    cambioEnCurso: () => hayCambioEnCursoEnAlgunaPestana(),
    refrescar: (tokens) => refrescarSesion(tokens),
    candado: conCandadoDeCuenta,
    reportar: reportarCuentas,
  });
  return llavero;
}

const registroDeClientes = crearRegistroDeClientes(
  (userId) =>
    crearClienteDeCuenta(userId, {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL!,
      anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      token: (id) => llaveroDelTelefono().token(id),
      fetch: fetchConLimite(fetch, process.env.NEXT_PUBLIC_SUPABASE_URL!),
    }),
  bandejaUnificadaActiva,
  // La boveda de verdad (localStorage): una cuenta que sale suelta su cliente.
  bovedaDelRegistro,
);

/** El cliente de Supabase de una cuenta guardada. Lanza con el interruptor apagado. */
export function clienteDeCuenta(userId: string): SupabaseClient<Database> {
  return registroDeClientes.cliente(userId);
}

export function soltarClienteDeCuenta(userId: string): void {
  registroDeClientes.soltar(userId);
}

export function puertoCambioReal(): PuertoCambio {
  const supabase = createClient();
  return {
    principal: {
      getSession: () => conTope(supabase.auth.getSession()),
      refreshSession: () => conTope(supabase.auth.refreshSession()),
      setSession: (tokens) => conTope(supabase.auth.setSession(tokens)),
    },
    probar: (tokens) => probarSesion(tokens),
    async soltarTokenPush(userId) {
      // El token de FCM es del telefono. Si no se suelta, los avisos de la
      // cuenta que se va aterrizan en la pantalla de la que entra. Mejor
      // esfuerzo de verdad: NUNCA lanza, ni por el tope ni por un 42501; se
      // reporta y quien llama sigue.
      try {
        // El builder de PostgREST es un thenable, no una Promise: se envuelve
        // para que conTope pueda competir con el.
        const { error } = await conTope(Promise.resolve(supabase.from("profiles").update({ fcm_token: null }).eq("id", userId)));
        if (error) reportarCuentas("soltar_token_push", error, "warning");
      } catch (excepcion) {
        reportarCuentas("soltar_token_push", excepcion, "warning");
      }
    },
    boveda: { guardar: guardarCuenta, quitar: quitarCuenta, buscar: buscarCuenta },
    marcar: marcarCambioEnCurso,
    desmarcar: desmarcarCambioEnCurso,
    // El mismo candado que el llavero (llaveroDelTelefono): sin navigator.locks,
    // su cola por pestaña vive en esta unica instancia.
    candado: conCandadoDeCuenta,
    reportar: reportarCuentas,
  };
}
