"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { eventosDeSesion, pantallaDeInteraccion, type EventoDeSesion } from "@/lib/metricas/interacciones-sesion";

const STORAGE_KEY = "vicino:interacciones-sesion:v1";
const INACTIVIDAD_MS = 30 * 60_000;
const LIMITE_RPC_MS = 5_000;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

type SesionLocal = { id: string; ultimaAccion: number };

function tiendaVisible(pathname: string) {
  const tienda = pathname.split("/")[2];
  return [...document.querySelectorAll<HTMLElement>("[data-interaccion-tienda]")]
    .some(elemento => elemento.dataset.interaccionTienda === tienda);
}

function leerSesion(): SesionLocal | undefined {
  try {
    const valor = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (valor && typeof valor.id === "string" && UUID.test(valor.id) && Number.isFinite(valor.ultimaAccion)) {
      return { id: valor.id, ultimaAccion: valor.ultimaAccion };
    }
  } catch { /* El almacenamiento es opcional en el WebView. */ }
}

export function InteraccionesSesionCapture() {
  const pathname = usePathname();
  const pantalla = pantallaDeInteraccion(pathname, useSearchParams().get("feed"));
  const ubicacion = useRef({ pathname, pantalla });
  const registrarVista = useRef<() => void>(undefined);

  useEffect(() => {
    ubicacion.current = { pathname, pantalla };
    registrarVista.current?.();
    if (pantalla !== "tienda" || tiendaVisible(pathname)) return;
    const observar = new MutationObserver(() => {
      if (!tiendaVisible(pathname)) return;
      registrarVista.current?.();
      observar.disconnect();
    });
    observar.observe(document.body, { childList: true, subtree: true });
    return () => observar.disconnect();
  }, [pathname, pantalla]);

  useEffect(() => {
    const supabase = createClient();
    let actor: string | null | undefined;
    let sesion = leerSesion();
    let vista: string | undefined;
    let vistaEnCurso: { clave: string } | undefined;
    let pausaHasta = 0;
    let cola: Promise<unknown> = Promise.resolve();
    const solicitudes = new Set<AbortController>();

    const disponible = () => Boolean(actor) && document.visibilityState === "visible" && navigator.onLine;

    function sesionActiva() {
      const ahora = Date.now();
      if (!sesion || ahora - sesion.ultimaAccion >= INACTIVIDAD_MS || sesion.ultimaAccion > ahora) {
        sesion = { id: crypto.randomUUID(), ultimaAccion: ahora };
      }
      return sesion;
    }

    function registrar(evento: EventoDeSesion, publicacion?: string) {
      if (!disponible() || solicitudes.size >= 12 || Date.now() < pausaHasta) return;
      const actual = sesionActiva();
      actual.ultimaAccion = Date.now();
      try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(actual)); } catch { /* Se conserva en memoria. */ }
      const controlador = new AbortController();
      solicitudes.add(controlador);
      const turno = cola.then(async () => {
        if (controlador.signal.aborted || !navigator.onLine || Date.now() < pausaHasta) return false;
        const timer = setTimeout(() => controlador.abort(), LIMITE_RPC_MS);
        try {
          const { data, error } = await supabase.rpc("registrar_interaccion_panel", {
            p_evento: evento, p_evento_id: crypto.randomUUID(), p_sesion_id: actual.id,
            p_publicacion_id: publicacion,
          }).abortSignal(controlador.signal);
          if (controlador.signal.aborted) return false;
          if (data === false || error?.code === "PGRST202") pausaHasta = Date.now() + 60_000;
          return data === true && !error;
        } catch {
          return false;
        } finally {
          clearTimeout(timer);
        }
      }).finally(() => solicitudes.delete(controlador));
      cola = turno;
      return turno;
    }

    function verPantalla() {
      const actual = ubicacion.current;
      if (!actual.pantalla) { vista = undefined; vistaEnCurso = undefined; return; }
      if (!disponible() || (actual.pantalla === "tienda" && !tiendaVisible(actual.pathname))) return;
      const clave = `${sesionActiva().id}:${actual.pantalla}:${actual.pathname}`;
      if (vista === clave || vistaEnCurso?.clave === clave) return;
      const envio = registrar(`${actual.pantalla}_vista`);
      if (!envio) return;
      const pendiente = { clave };
      vistaEnCurso = pendiente;
      void envio.then(confirmada => {
        if (vistaEnCurso !== pendiente) return;
        vistaEnCurso = undefined;
        if (confirmada) vista = clave;
      });
    }

    function pulsar({ target }: MouseEvent) {
      if (!(target instanceof Element) || !ubicacion.current.pantalla || !disponible()) return;
      const control = target.closest("a, button, [role='button']");
      if (!control || control.matches(":disabled, [aria-disabled='true']")) return;
      const codigo = control.getAttribute("data-interaccion");
      if (!codigo?.startsWith(`${ubicacion.current.pantalla}_`) || codigo.endsWith("_vista") || !Object.hasOwn(eventosDeSesion, codigo)) return;
      verPantalla();
      const publicacion = control.getAttribute("data-interaccion-publicacion") ?? "";
      void registrar(codigo as EventoDeSesion, UUID.test(publicacion) ? publicacion : undefined);
    }

    registrarVista.current = verPantalla;
    let inicioSesion: ReturnType<typeof setTimeout> | undefined;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, auth) => {
      const siguiente = auth?.user && !auth.user.is_anonymous ? auth.user.id : null;
      if (actor === siguiente) return;
      if (actor !== undefined) {
        for (const solicitud of solicitudes) solicitud.abort();
        solicitudes.clear();
        cola = Promise.resolve();
        try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* Almacenamiento opcional. */ }
        sesion = undefined;
        vista = undefined;
        vistaEnCurso = undefined;
        pausaHasta = 0;
      }
      actor = siguiente;
      clearTimeout(inicioSesion);
      inicioSesion = setTimeout(verPantalla, 0);
    });
    document.addEventListener("click", pulsar, true);
    document.addEventListener("visibilitychange", verPantalla);
    window.addEventListener("online", verPantalla);
    return () => {
      clearTimeout(inicioSesion);
      subscription.unsubscribe();
      for (const solicitud of solicitudes) solicitud.abort();
      registrarVista.current = undefined;
      document.removeEventListener("click", pulsar, true);
      document.removeEventListener("visibilitychange", verPantalla);
      window.removeEventListener("online", verPantalla);
    };
  }, []);

  return null;
}
