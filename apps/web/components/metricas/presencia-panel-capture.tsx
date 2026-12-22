"use client";

import { useEffect } from "react";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { createClient } from "@/lib/supabase/client";

const INTERVALO_MS = 8_000;
const INTERVALO_LEGADO_MS = 35_000;
const PAUSA_MS = 5 * 60_000;
const LIMITE_RPC_MS = 6_000;
const VOLVER_A_COMPROBAR_MS = 60_000;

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
    let actor: string | null = null;
    let sesion = crypto.randomUUID();
    let orden = 0;
    let protocolo: "actual" | "legado" | undefined;
    let comprobarProtocoloEn = 0;
    let appActiva = !nativa;
    let redNativaConectada = !nativa;
    let enPrimerPlano = false;
    let suspendida = false;
    let intentoEntrada = false;
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    let enVuelo: AbortController | undefined;

    const puedeEnviar = () => montado && !suspendida && Boolean(actor) && appActiva && redNativaConectada &&
      document.visibilityState === "visible" && navigator.onLine;

    function actualizarEstado() {
      const siguiente = puedeEnviar();
      if (siguiente === enPrimerPlano) return;
      enPrimerPlano = siguiente;
      clearTimeout(temporizador);
      enVuelo?.abort();
      enVuelo = undefined;
      if (enPrimerPlano) {
        comprobarProtocoloEn = 0;
        temporizador = setTimeout(() => void enviar(), 0);
      } else if (intentoEntrada && protocolo !== "legado" && actor && navigator.onLine) {
        intentoEntrada = false;
        void supabase.rpc("actualizar_presencia_panel", {
          p_sesion_id: sesion,
          p_orden: ++orden,
          p_en_primer_plano: false,
        }).then(undefined, () => {});
      }
    }

    async function enviar() {
      if (!puedeEnviar() || enVuelo) return;
      const solicitud = new AbortController();
      enVuelo = solicitud;
      let espera = INTERVALO_MS;
      const limite = setTimeout(() => solicitud.abort(new DOMException("VICINO_METRICA_TIMEOUT", "TimeoutError")), LIMITE_RPC_MS);
      try {
        if (protocolo !== "legado" || Date.now() >= comprobarProtocoloEn) {
          intentoEntrada = true;
          const { data, error } = await supabase.rpc("actualizar_presencia_panel", {
            p_sesion_id: sesion,
            p_orden: ++orden,
            p_en_primer_plano: true,
          }).abortSignal(solicitud.signal);
          if (solicitud.signal.aborted || enVuelo !== solicitud) return;
          if (error?.code === "PGRST202") {
            protocolo = "legado";
            comprobarProtocoloEn = Date.now() + VOLVER_A_COMPROBAR_MS;
            intentoEntrada = false;
          } else {
            if (!error) {
              protocolo = "actual";
              if (data === false) {
                intentoEntrada = false;
                espera = PAUSA_MS;
              }
            }
            return;
          }
        }
        const { data, error } = await supabase.rpc("registrar_presencia_panel").abortSignal(solicitud.signal);
        espera = data === true && !error ? INTERVALO_LEGADO_MS : PAUSA_MS;
      } catch {
        // El latido se reintenta mientras la pantalla siga activa.
      } finally {
        clearTimeout(limite);
        if (enVuelo === solicitud) {
          enVuelo = undefined;
          if (enPrimerPlano) temporizador = setTimeout(() => void enviar(), espera);
        }
      }
    }

    // El callback corre bajo el cerrojo de Auth. El temporizador hace la RPC después.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, session) => {
      const siguiente = session?.user && !session.user.is_anonymous ? session.user.id : null;
      if (siguiente === actor) return;
      actor = null;
      actualizarEstado();
      actor = siguiente;
      sesion = crypto.randomUUID();
      orden = 0;
      intentoEntrada = false;
      actualizarEstado();
    });
    const suspender = () => { suspendida = true; actualizarEstado(); };
    const reanudar = () => { suspendida = false; actualizarEstado(); };
    document.addEventListener("visibilitychange", actualizarEstado);
    window.addEventListener("online", actualizarEstado);
    window.addEventListener("offline", actualizarEstado);
    window.addEventListener("pagehide", suspender);
    window.addEventListener("pageshow", reanudar);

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
        ({ isActive }) => { appActiva = isActive; actualizarEstado(); },
        registrar,
      )).catch(() => {});
      void import("@capacitor/network").then(({ Network }) => observarEstadoNativo(
        actualizar => Network.addListener("networkStatusChange", actualizar),
        () => Network.getStatus(),
        ({ connected }) => { redNativaConectada = connected; actualizarEstado(); },
        registrar,
      )).catch(() => {});
    }

    return () => {
      montado = false;
      actualizarEstado();
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", actualizarEstado);
      window.removeEventListener("online", actualizarEstado);
      window.removeEventListener("offline", actualizarEstado);
      window.removeEventListener("pagehide", suspender);
      window.removeEventListener("pageshow", reanudar);
      for (const listener of listenersNativos) void listener.remove().catch(() => {});
    };
  }, []);

  return null;
}
