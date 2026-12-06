"use client";

/**
 * Los puertos REALES de lib/cuentas/cambio.ts: el cliente de Supabase de la
 * app, la boveda, la marca de cambio en curso y Sentry.
 *
 * Separado de cambio.ts para que ese modulo se pueda probar con node:test sin
 * navegador ni red. Aqui no hay logica, solo cables.
 *
 * Las llamadas de auth del cliente principal van con tope (lib/auth/con-tope):
 * fetchConLimite no acota /auth/v1/* y un socket parado en un movil tarda
 * minutos en morir. El tope no cancela la peticion: si un setSession cuaja
 * despues del plazo, la cookie cambia igual y session-data-provider, ya sin
 * marca, recarga con la cuenta nueva. Es el estado real, solo que mas tarde.
 */
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/client";
import { conTope } from "@/lib/auth/con-tope";
import { crearCandado, type Candado } from "./candado";
import { buscarCuenta, guardarCuenta, quitarCuenta } from "./boveda";
import { desmarcarCambioEnCurso, marcarCambioEnCurso } from "./cambio-en-curso";
import type { PuertoCambio } from "./cambio";
import { probarSesion } from "./sesion-aislada";

export function reportarCuentas(paso: string, error: unknown, nivel: "warning" | "error" = "error"): void {
  // Solo el paso y la clase del error: por aqui no pasa ningun token.
  const estado = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  Sentry.captureException(error, {
    level: nivel,
    tags: { modulo: "cuentas", paso },
    contexts: { auth: { status: typeof estado === "number" ? estado : null } },
  });
}

let avisadoSinLocks = false;

/** Candado exclusivo por cuenta sobre navigator.locks (respaldo por pestana si no existe). */
export const conCandadoDeCuenta: Candado = crearCandado({
  locks: () => {
    if (typeof navigator === "undefined" || !navigator.locks) return null;
    const reales = navigator.locks;
    return {
      // El callback real recibe un `lock` que no se usa.
      request: async <T>(nombre: string, opciones: { mode: "exclusive" }, tarea: () => Promise<T>): Promise<T> =>
        await reales.request(nombre, { mode: opciones.mode }, () => tarea()),
    };
  },
  avisarSinLocks: () => {
    if (avisadoSinLocks) return;
    avisadoSinLocks = true;
    reportarCuentas("candado_sin_locks", new Error("navigator.locks no disponible"), "warning");
  },
});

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
    reportar: reportarCuentas,
  };
}
