"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { eventoDeControl, seccionDeInteraccion, uuidDeInteraccion } from "@/lib/metricas/interacciones-controles";
import { eventosDeSesion, type EventoDeInteraccion, type EventoDeSesion } from "@/lib/metricas/interacciones-sesion";

const STORAGE_KEY = "vicino:interacciones-sesion:v2";
const INACTIVIDAD_MS = 30 * 60_000;
const LIMITE_RPC_MS = 5_000;
const VIGENCIA_PERMISO_MS = 60_000;
const SELECTOR_CONTROL = [
  "a[href]", "button", "summary", "select", "[role='link']", "[role='button']",
  "[role='switch']", "[role='tab']", "[role='menuitem']", "[role='checkbox']", "[role='radio']",
  "input[type='submit']", "input[type='button']", "input[type='reset']",
  "input[type='checkbox']", "input[type='radio']", "input[type='file']",
].join(", ");

type SesionLocal = { id: string; actor: string; ultimaAccion: number };

function tiendaVisible(pathname: string) {
  const tienda = pathname.split("/")[2];
  return [...document.querySelectorAll<HTMLElement>("[data-interaccion-tienda]")]
    .some(elemento => elemento.dataset.interaccionTienda === tienda);
}

function leerSesion(): SesionLocal | undefined {
  try {
    const valor = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (valor && typeof valor.id === "string" && uuidDeInteraccion.test(valor.id)
      && typeof valor.actor === "string" && Number.isFinite(valor.ultimaAccion)) {
      return { id: valor.id, actor: valor.actor, ultimaAccion: valor.ultimaAccion };
    }
  } catch { /* El almacenamiento es opcional en el WebView. */ }
}

export function idSesionParaPublicacion() {
  const sesion = leerSesion();
  return sesion && Date.now() - sesion.ultimaAccion < INACTIVIDAD_MS ? sesion.id : undefined;
}

export function InteraccionesSesionCapture() {
  const pathname = usePathname();
  const pantalla = seccionDeInteraccion(pathname, useSearchParams().get("feed"));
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
    let permisoHasta = 0;
    let capturaPermitida = false;
    let cola: Promise<unknown> = Promise.resolve();
    const solicitudes = new Set<AbortController>();

    const disponible = () => Boolean(actor) && document.visibilityState === "visible" && navigator.onLine;

    function sesionActiva() {
      const ahora = Date.now();
      if (!actor) return;
      if (!sesion || sesion.actor !== actor || ahora - sesion.ultimaAccion >= INACTIVIDAD_MS || sesion.ultimaAccion > ahora) {
        sesion = { id: crypto.randomUUID(), actor, ultimaAccion: ahora };
      }
      return sesion;
    }

    function registrar(evento: EventoDeInteraccion, publicacion?: string) {
      if (!disponible() || solicitudes.size >= 32 || (!capturaPermitida && Date.now() < permisoHasta)) return;
      const actual = sesionActiva();
      if (!actual) return;
      actual.ultimaAccion = Date.now();
      try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(actual)); } catch { /* Se conserva en memoria. */ }
      const controlador = new AbortController();
      const eventoId = crypto.randomUUID();
      solicitudes.add(controlador);
      const turno = cola.then(async () => {
        if (controlador.signal.aborted || !navigator.onLine) return false;
        const timer = setTimeout(() => controlador.abort(), LIMITE_RPC_MS);
        try {
          if (Date.now() >= permisoHasta) {
            const permiso = await supabase.rpc("puede_capturar_interacciones_panel").abortSignal(controlador.signal);
            if (controlador.signal.aborted) return false;
            capturaPermitida = !permiso.error && permiso.data === true;
            permisoHasta = Date.now() + (permiso.error && permiso.error.code !== "PGRST202" ? LIMITE_RPC_MS : VIGENCIA_PERMISO_MS);
          }
          if (!capturaPermitida) return false;
          const { data, error } = await supabase.rpc("registrar_interaccion_panel", {
            p_evento: evento, p_evento_id: eventoId, p_sesion_id: actual.id,
            p_publicacion_id: publicacion,
          }).abortSignal(controlador.signal);
          if (controlador.signal.aborted) return false;
          if (data === false || error?.code === "PGRST202") permisoHasta = 0;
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
      const sesionEnCurso = sesionActiva();
      if (!sesionEnCurso) return;
      const clave = `${sesionEnCurso.id}:${actual.pantalla}:${actual.pathname}`;
      if (vista === clave || vistaEnCurso?.clave === clave) return;
      const codigo = `${actual.pantalla}_vista`;
      const envio = registrar(Object.hasOwn(eventosDeSesion, codigo) ? codigo as EventoDeSesion : `${actual.pantalla}:vista`);
      if (!envio) return;
      const pendiente = { clave };
      vistaEnCurso = pendiente;
      void envio.then(confirmada => {
        if (vistaEnCurso !== pendiente) return;
        vistaEnCurso = undefined;
        if (confirmada) vista = clave;
      });
    }

    function pulsar({ target, isTrusted, type, button }: MouseEvent) {
      const { pantalla } = ubicacion.current;
      if (!isTrusted || !(target instanceof Element) || !pantalla || !disponible()) return;
      const control = target.closest(SELECTOR_CONTROL);
      if (!control || control.matches(":disabled, [aria-disabled='true']") || control.closest("[data-sin-interacciones]")) return;
      if (type === "auxclick" && (button !== 1 || !control.matches("a[href]"))) return;
      const codigo = control.getAttribute("data-interaccion");
      const evento = codigo?.startsWith(`${pantalla}_`) && !codigo.endsWith("_vista") && Object.hasOwn(eventosDeSesion, codigo)
        ? codigo as EventoDeSesion : eventoDeControl(pantalla, control);
      verPantalla();
      const publicacion = control.closest("[data-interaccion-publicacion]")?.getAttribute("data-interaccion-publicacion") ?? "";
      const admitePublicacion = evento === "inicio_abrir_ficha" || evento === "inicio_guardar"
        || evento === "siguiendo_abrir_ficha" || evento === "tienda_abrir_ficha"
        || (evento.includes(":") && ["ficha", "tienda", "siguiendo", "inicio"].includes(pantalla));
      void registrar(evento, admitePublicacion && uuidDeInteraccion.test(publicacion) ? publicacion : undefined);
    }

    registrarVista.current = verPantalla;
    let inicioSesion: ReturnType<typeof setTimeout> | undefined;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, auth) => {
      const siguiente = auth?.user && !auth.user.is_anonymous ? auth.user.id : null;
      if (actor === siguiente) return;
      if (actor !== undefined || (sesion && sesion.actor !== siguiente)) {
        for (const solicitud of solicitudes) solicitud.abort();
        solicitudes.clear();
        cola = Promise.resolve();
        try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* Almacenamiento opcional. */ }
        sesion = undefined;
        vista = undefined;
        vistaEnCurso = undefined;
        permisoHasta = 0;
        capturaPermitida = false;
      }
      actor = siguiente;
      clearTimeout(inicioSesion);
      inicioSesion = setTimeout(verPantalla, 0);
    });
    document.addEventListener("click", pulsar, true);
    document.addEventListener("auxclick", pulsar, true);
    document.addEventListener("visibilitychange", verPantalla);
    window.addEventListener("online", verPantalla);
    return () => {
      clearTimeout(inicioSesion);
      subscription.unsubscribe();
      for (const solicitud of solicitudes) solicitud.abort();
      registrarVista.current = undefined;
      document.removeEventListener("click", pulsar, true);
      document.removeEventListener("auxclick", pulsar, true);
      document.removeEventListener("visibilitychange", verPantalla);
      window.removeEventListener("online", verPantalla);
    };
  }, []);

  return null;
}
