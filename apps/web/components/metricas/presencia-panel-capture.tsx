"use client";

import { useEffect } from "react";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { createClient } from "@/lib/supabase/client";

const INTERVALO_MS = 35_000;
const PAUSA_MS = 5 * 60_000;
const LIMITE_RPC_MS = 15_000;

function observarEstadoNativo<Estado>(
  suscribir: (actualizar: (estado: Estado) => void) => Promise<PluginListenerHandle>,
  leer: () => Promise<Estado>,
  actualizar: (estado: Estado) => void,
  registrar: (handle: PluginListenerHandle) => boolean,
) {
  let recibioEvento = false;
  return (async () => {
    const handle = await suscribir((estado) => {
      recibioEvento = true;
      actualizar(estado);
    });
    if (!registrar(handle)) return;
    const inicial = await leer();
    if (!recibioEvento) actualizar(inicial);
  })();
}

/** La identidad y el instante del latido los determina la base de datos. */
export function PresenciaPanelCapture() {
  useEffect(() => {
    const supabase = createClient();
    const nativa = Capacitor.isNativePlatform();
    const listenersNativos: PluginListenerHandle[] = [];
    let montado = true;
    let autenticado = false;
    let appActiva = !nativa;
    let redNativaConectada = !nativa;
    let proximoLatido = 0;
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    let enVuelo: AbortController | undefined;

    const puedeEnviar = () => montado && autenticado && appActiva && redNativaConectada &&
      document.visibilityState === "visible" && navigator.onLine;

    function programar() {
      clearTimeout(temporizador);
      if (!puedeEnviar()) {
        enVuelo?.abort();
        return;
      }
      if (!enVuelo) temporizador = setTimeout(() => void enviar(), Math.max(0, proximoLatido - Date.now()));
    }

    async function enviar() {
      if (!puedeEnviar() || enVuelo) return;
      const solicitud = new AbortController();
      enVuelo = solicitud;
      proximoLatido = Date.now() + INTERVALO_MS;
      let respondio = false;
      let vencio = false;
      const limite = setTimeout(() => {
        vencio = true;
        solicitud.abort();
      }, LIMITE_RPC_MS);
      try {
        const { data, error } = await supabase.rpc("registrar_presencia_panel").abortSignal(solicitud.signal);
        respondio = data === true && !error;
      } catch {
        // Una red caída o un despliegue sin el RPC enfrían la próxima petición.
      } finally {
        clearTimeout(limite);
        if (!respondio && (!solicitud.signal.aborted || vencio)) proximoLatido = Date.now() + PAUSA_MS;
        enVuelo = undefined;
        programar();
      }
    }

    // El callback corre bajo el cerrojo de Auth. El temporizador hace la RPC después.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, session) => {
      autenticado = Boolean(session?.user && !session.user.is_anonymous);
      programar();
    });
    document.addEventListener("visibilitychange", programar);
    window.addEventListener("online", programar);
    window.addEventListener("offline", programar);

    function registrar(handle: PluginListenerHandle) {
      if (!montado) {
        void handle.remove().catch(() => {});
        return false;
      }
      listenersNativos.push(handle);
      return true;
    }

    if (nativa) {
      // Desestructura el módulo dentro del callback. Resolver al proxy del plugin
      // directamente haría que una promesa intentara llamar a su método nativo `then`.
      void import("@capacitor/app").then(({ App }) => observarEstadoNativo(
        actualizar => App.addListener("appStateChange", actualizar),
        () => App.getState(),
        ({ isActive }) => { appActiva = isActive; programar(); },
        registrar,
      )).catch(() => {});
      void import("@capacitor/network").then(({ Network }) => observarEstadoNativo(
        actualizar => Network.addListener("networkStatusChange", actualizar),
        () => Network.getStatus(),
        ({ connected }) => { redNativaConectada = connected; programar(); },
        registrar,
      )).catch(() => {});
    }

    return () => {
      montado = false;
      programar();
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", programar);
      window.removeEventListener("online", programar);
      window.removeEventListener("offline", programar);
      for (const listener of listenersNativos) void listener.remove().catch(() => {});
    };
  }, []);

  return null;
}
