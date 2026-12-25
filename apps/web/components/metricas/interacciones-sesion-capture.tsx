"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { eventoDeControl, eventoDeFormulario, seccionDeInteraccion, uuidDeInteraccion } from "@/lib/metricas/interacciones-controles";
import { eventosDeSesion, type EventoDeInteraccion, type EventoDeSesion } from "@/lib/metricas/interacciones-sesion";
import { UNIVERSITY_CATEGORY } from "@/lib/university";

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
  const params = useSearchParams();
  const pantalla = seccionDeInteraccion(pathname, params.get("feed"));
  const filtro = params.get("category");
  const categoria = pantalla === "buscar" && (!params.get("page") || params.get("page") === "1")
    ? filtro === UNIVERSITY_CATEGORY ? params.get("subcategory") : filtro : null;
  const ubicacion = useRef({ pathname, pantalla, categoria });
  const registrarVista = useRef<() => void>(undefined);

  useEffect(() => {
    ubicacion.current = { pathname, pantalla, categoria };
    registrarVista.current?.();
    const listo = () => pantalla === "tienda" ? tiendaVisible(pathname)
      : document.querySelector<HTMLElement>("[data-interaccion-categoria]")?.dataset.interaccionCategoria === categoria;
    if ((pantalla !== "tienda" && !categoria) || listo()) return;
    const observar = new MutationObserver(() => {
      if (!listo()) return;
      registrarVista.current?.();
      observar.disconnect();
    });
    observar.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-interaccion-categoria"] });
    return () => observar.disconnect();
  }, [pathname, pantalla, categoria]);

  useEffect(() => {
    const supabase = createClient();
    let actor: string | null | undefined;
    let sesion = leerSesion();
    let vista: string | undefined;
    let vistaEnCurso: { clave: string } | undefined;
    let categoriaVista: string | undefined;
    let reintentarCategoriaDesde = 0;
    let reintentarInicioCategoriaDesde = 0;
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

    function registrar(evento: EventoDeInteraccion, publicacion?: string, filtroCategoria?: string, categoriaInicio?: string) {
      if (!disponible() || solicitudes.size >= 32 || (!capturaPermitida && Date.now() < permisoHasta)) return;
      if (filtroCategoria && Date.now() < reintentarCategoriaDesde) return;
      const actual = sesionActiva();
      if (!actual) return;
      actual.ultimaAccion = Date.now();
      try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(actual)); } catch { /* Se conserva en memoria. */ }
      const controlador = new AbortController();
      const eventoId = crypto.randomUUID();
      solicitudes.add(controlador);
      const turno = cola.then(async () => {
        if (controlador.signal.aborted || !navigator.onLine) return false;
        if (filtroCategoria && Date.now() < reintentarCategoriaDesde) return false;
        const timer = setTimeout(() => controlador.abort(new DOMException("VICINO_METRICA_TIMEOUT", "TimeoutError")), LIMITE_RPC_MS);
        try {
          if (Date.now() >= permisoHasta) {
            const permiso = await supabase.rpc("puede_capturar_interacciones_panel").abortSignal(controlador.signal);
            if (controlador.signal.aborted) return false;
            capturaPermitida = !permiso.error && permiso.data === true;
            permisoHasta = Date.now() + (permiso.error && permiso.error.code !== "PGRST202" ? LIMITE_RPC_MS : VIGENCIA_PERMISO_MS);
          }
          if (!capturaPermitida) return false;
          const intentoCategoriaInicio = Boolean(!filtroCategoria && evento === "inicio_categoria"
            && categoriaInicio && Date.now() >= reintentarInicioCategoriaDesde);
          const respuesta = filtroCategoria
            ? supabase.rpc("registrar_busqueda_categoria_panel", { p_categoria: filtroCategoria, p_sesion_id: actual.id })
            : intentoCategoriaInicio
              ? supabase.rpc("registrar_categoria_inicio_panel", {
                p_categoria: categoriaInicio!, p_evento_id: eventoId, p_sesion_id: actual.id,
              })
              : supabase.rpc("registrar_interaccion_panel", {
                p_evento: evento, p_evento_id: eventoId, p_sesion_id: actual.id, p_publicacion_id: publicacion,
              });
          let { data, error } = await respuesta.abortSignal(controlador.signal);
          if (controlador.signal.aborted) return false;
          if (intentoCategoriaInicio && error?.code === "PGRST202") {
            // El desglose por categoría en Inicio puede desplegarse antes que su RPC.
            reintentarInicioCategoriaDesde = Date.now() + VIGENCIA_PERMISO_MS;
            ({ data, error } = await supabase.rpc("registrar_interaccion_panel", {
              p_evento: evento, p_evento_id: eventoId, p_sesion_id: actual.id, p_publicacion_id: publicacion,
            }).abortSignal(controlador.signal));
            if (controlador.signal.aborted) return false;
          }
          if (filtroCategoria) {
            // El agregado por categoría puede llegar después de la captura general.
            if (error?.code === "PGRST202") reintentarCategoriaDesde = Date.now() + VIGENCIA_PERMISO_MS;
          } else if (data === false || error?.code === "PGRST202") permisoHasta = 0;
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
      const elegida = actual.categoria;
      if (elegida && document.querySelector<HTMLElement>("[data-interaccion-categoria]")?.dataset.interaccionCategoria === elegida) {
        const claveCategoria = `${sesionEnCurso.id}:${elegida}`;
        if (categoriaVista !== claveCategoria) {
          const envio = registrar("buscar:filtro", undefined, elegida);
          if (envio) {
            categoriaVista = claveCategoria;
            void envio.then(guardada => {
              if (!guardada && categoriaVista === claveCategoria) categoriaVista = undefined;
            });
          }
        }
      } else categoriaVista = undefined;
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

    // Enter en la caja del chat aprieta «Enviar» por código. Ese clic no es de la persona y no cuenta;
    // el envío del formulario que sale de él, sí.
    let porCodigo: EventTarget | null = null;
    function pulsar({ target, isTrusted, type, button }: MouseEvent) {
      porCodigo = isTrusted ? null : target;
      if (isTrusted) contar(target, type === "auxclick" ? button : undefined);
    }
    function enviar({ target, submitter, isTrusted }: SubmitEvent) {
      if (isTrusted && submitter && submitter === porCodigo) contar(submitter);
      else if (isTrusted && !submitter && target instanceof Element) contarFormulario(target);
      porCodigo = null;
    }

    function contarFormulario(form: Element) {
      const { pantalla } = ubicacion.current;
      if (!pantalla || !disponible() || form.closest("[data-sin-interacciones]")) return;
      const evento = eventoDeFormulario(pantalla, form);
      if (!evento) return;
      verPantalla();
      void registrar(evento);
    }

    /** `botonAuxiliar`: solo si fue un toque con otro botón del ratón. */
    function contar(target: EventTarget | null, botonAuxiliar?: number) {
      const { pantalla } = ubicacion.current;
      if (!(target instanceof Element) || !pantalla || !disponible()) return;
      const control = target.closest(SELECTOR_CONTROL);
      if (!control || control.matches(":disabled, [aria-disabled='true']") || control.closest("[data-sin-interacciones]")) return;
      if (botonAuxiliar !== undefined && (botonAuxiliar !== 1 || !control.matches("a[href]"))) return;
      const codigo = control.getAttribute("data-interaccion");
      const evento = codigo?.startsWith(`${pantalla}_`) && !codigo.endsWith("_vista") && Object.hasOwn(eventosDeSesion, codigo)
        ? codigo as EventoDeSesion : eventoDeControl(pantalla, control);
      verPantalla();
      const publicacion = control.closest("[data-interaccion-publicacion]")?.getAttribute("data-interaccion-publicacion") ?? "";
      const admitePublicacion = evento === "inicio_abrir_ficha" || evento === "inicio_guardar"
        || evento === "siguiendo_abrir_ficha" || evento === "tienda_abrir_ficha"
        || (evento.includes(":") && ["ficha", "tienda", "siguiendo", "inicio"].includes(pantalla));
      const slugInicio = evento === "inicio_categoria"
        ? control.getAttribute("data-interaccion-inicio-categoria")?.trim()
        : undefined;
      const categoriaInicio = slugInicio && slugInicio.length <= 100 && slugInicio !== UNIVERSITY_CATEGORY
        ? slugInicio : undefined;
      void registrar(evento, admitePublicacion && uuidDeInteraccion.test(publicacion) ? publicacion : undefined, undefined, categoriaInicio);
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
        categoriaVista = undefined;
        reintentarCategoriaDesde = 0;
        reintentarInicioCategoriaDesde = 0;
        permisoHasta = 0;
        capturaPermitida = false;
      }
      actor = siguiente;
      clearTimeout(inicioSesion);
      inicioSesion = setTimeout(verPantalla, 0);
    });
    document.addEventListener("click", pulsar, true);
    document.addEventListener("auxclick", pulsar, true);
    document.addEventListener("submit", enviar, true);
    document.addEventListener("visibilitychange", verPantalla);
    window.addEventListener("online", verPantalla);
    return () => {
      clearTimeout(inicioSesion);
      subscription.unsubscribe();
      for (const solicitud of solicitudes) solicitud.abort();
      registrarVista.current = undefined;
      document.removeEventListener("click", pulsar, true);
      document.removeEventListener("auxclick", pulsar, true);
      document.removeEventListener("submit", enviar, true);
      document.removeEventListener("visibilitychange", verPantalla);
      window.removeEventListener("online", verPantalla);
    };
  }, []);

  return null;
}
