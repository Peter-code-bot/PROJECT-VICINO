"use client";

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { AlertCircle, Check, CheckCheck, Clock, Send } from "lucide-react";

import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { Button } from "@/components/ui/button";
import { useVisibleWhatsAppRead } from "@/hooks/use-visible-whatsapp-read";
import { createClient } from "@/lib/supabase/client";
import { canalesGestionados } from "@/lib/realtime/canales-gestionados";
import type { RedConectable } from "@/lib/redes/estados-de-conexion";
import { guardarBorrador, leerBorrador, type EnvioDudoso } from "@/lib/whatsapp/borrador";
import {
  MENSAJE_DEMASIADO_LARGO,
  MENSAJE_SIN_CONFIRMAR,
  TEXTO_MAXIMO_WHATSAPP,
  YA_NO_ESTA_CONECTADO,
  mensajeParaUsuario,
  textoDeMensaje,
} from "@/lib/whatsapp/presentacion";
import { etiquetaVentana, ventanaWhatsApp, type EstadoVentana } from "@/lib/whatsapp/ventana";
import { cn } from "@/lib/utils";
import { useRouter } from "next/navigation";
import { marcarLeidaWhatsApp, responderWhatsApp, type ResultadoResponder } from "./actions";
import { BorrarMensaje, OpcionesDeConversacion } from "./borrar-en-el-hilo";

export interface MensajeHilo {
  id: string;
  direccion: "entrante" | "saliente";
  tipo: string;
  texto: string | null;
  estado: string;
  /** Codigo de Meta (o propio, negativo) de un envio fallido. El detalle crudo no viaja al cliente. */
  error_codigo: number | null;
  marca_tiempo: string;
  /** La hora de su ultima edicion: el texto ya es el nuevo. */
  editado_at?: string | null;
  /** Quien lo mando lo elimino para todos, o lo borro su tienda: ya no trae texto. En las otras dos redes lo dice su `tipo`. */
  eliminado_at?: string | null;
}

/** `desconectado`: su tienda la solto desde «Mis redes». */
export type EstadoCanal = "activo" | "pausado" | "desconectado" | "desconocido";

/** Lo que cambia de una red a otra. Instagram y Messenger lo dan en ../redes/hilo-redes.tsx. */
export interface CanalDeHilo {
  red: RedConectable;
  ruta: string;
  tablaMensajes: string;
  tablaConversaciones: string;
  maximo: number;
  /** Cuanto ocupa un texto, contado como lo cuenta la red. */
  medir: (texto: string) => number;
  responder: (datos: { conversacionId: string; texto: string }) => Promise<ResultadoResponder>;
  marcarLeida: (datos: { conversacionId: string }) => Promise<{ ok: boolean }>;
  etiquetaVentana: (ventana: EstadoVentana) => string;
  textoDeMensaje: (mensaje: Pick<MensajeHilo, "tipo" | "texto" | "eliminado_at">) => string;
  mensajeParaUsuario: (codigo: number | null) => string;
  avisos: Record<Exclude<EstadoCanal, "activo">, string>;
  /** El color de lo que manda el negocio. */
  burbuja: string;
}

export interface PropsDeHilo {
  conversacionId: string;
  nombre: string;
  /** Lo que va debajo del nombre: el numero o el usuario, o la red y su usuario. */
  numero: string;
  ultimoEntranteAt: string | null;
  estadoCanal: EstadoCanal;
  mensajes: MensajeHilo[];
  errorCarga: boolean;
  /** Hora del mensaje con el que empiezan los anteriores; null si ya se ven todos. */
  anterioresDesde: string | null;
  viendoAnteriores: boolean;
  /** Cambia con cada mensaje sin leer; null si no hay ninguno. */
  porLeer: string | null;
  /** Si la base ya sabe borrar (20261231001100). Con la de antes no sale ningún botón para eso. */
  sePuedeBorrar: boolean;
}

function EstadoEnvio({ estado }: { estado: string }) {
  const comun = "h-3.5 w-3.5 shrink-0";
  switch (estado) {
    case "pendiente":
      return <Clock className={cn(comun, "opacity-70")} aria-label="Sin confirmar" />;
    case "enviado":
      return <Check className={comun} aria-label="Enviado" />;
    case "entregado":
      return <CheckCheck className={comun} aria-label="Entregado" />;
    case "leido":
      return <CheckCheck className={cn(comun, "text-sky-300")} aria-label="Leído" />;
    case "fallido":
      return <AlertCircle className={cn(comun, "text-red-200")} aria-label="No se envió" />;
    default:
      return null;
  }
}

const horaFormatter = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });
/** Para los mensajes anteriores: con la hora sola no se sabe de que dia son. */
const diaYHoraFormatter = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Un envio normal esta pendiente un momento: Meta contesta en segundos y se le espera 15 como mucho. */
const ENVIO_NORMAL_MS = 30_000;
/** Lo que espera la base para dejar borrar uno que quiza se esta mandando. */
const EN_CAMINO_MS = 2 * 60_000;

/**
 * true solo despues de hidratar. La hora se pinta con la zona del navegador,
 * que no es la del servidor (UTC): formatearla en el servidor daria un texto
 * distinto al del cliente y React lo marcaria como error de hidratacion.
 */
function useHidratado() {
  return useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
}

const WHATSAPP: CanalDeHilo = {
  red: "whatsapp",
  ruta: "/chat/whatsapp",
  tablaMensajes: "mensajes_whatsapp",
  tablaConversaciones: "conversaciones_whatsapp",
  maximo: TEXTO_MAXIMO_WHATSAPP,
  medir: (texto) => texto.length,
  responder: responderWhatsApp,
  marcarLeida: marcarLeidaWhatsApp,
  etiquetaVentana,
  textoDeMensaje,
  mensajeParaUsuario,
  avisos: {
    pausado: "Tu número está pausado: no puedes responder hasta que el equipo de VICINO lo reactive. Los mensajes que te lleguen se siguen guardando.",
    desconectado: YA_NO_ESTA_CONECTADO,
    desconocido: "No se pudo comprobar el estado de tu número. Recarga la página; si sigue así, avisa al equipo de VICINO.",
  },
  burbuja: "bg-emerald-600",
};

/** Del cliente no hay nada: el negocio escribió primero, desde su teléfono, o borró lo que tenía suyo. */
const SIN_ESCRIBIR = "Cuando este cliente te escriba, podrás contestarle desde aquí.";

const ENLACE = "inline-flex h-11 items-center self-center rounded-xl px-4 text-sm font-semibold text-brand-texto transition-colors hover:bg-[color:var(--brand-tint-strong)]";

export function HiloWhatsApp({
  conversacionId,
  nombre,
  numero,
  ultimoEntranteAt,
  estadoCanal,
  mensajes,
  errorCarga,
  anterioresDesde,
  viendoAnteriores,
  porLeer,
  sePuedeBorrar,
  canal = WHATSAPP,
}: PropsDeHilo & { canal?: CanalDeHilo }) {
  const router = useRouter();
  const hidratado = useHidratado();
  const [texto, setTexto] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Lo que se mandaba cuando se corto la llamada, y la hora del ultimo mensaje que se veia. */
  const [cortado, setCortado] = useState<EnvioDudoso | null>(null);
  const [enviando, startEnviar] = useTransition();
  // Reloj del cliente: la ventana se calcula aqui para que la etiqueta no salga
  // en la hora del servidor (UTC) ni se quede vieja.
  const [ahora, setAhora] = useState<number>(() => Date.now());
  const hiloRef = useRef<HTMLDivElement>(null);
  const ultimoIdRef = useRef<string | null>(null);

  const ventana = ventanaWhatsApp(ultimoEntranteAt, ahora);
  const puedeResponder = estadoCanal === "activo" && ventana.abierta;
  const ultimo = mensajes[mensajes.length - 1];
  const ruta = `${canal.ruta}/${conversacionId}`;
  const largo = canal.medir(texto.trim());
  const noCabe = largo > canal.maximo;

  // La llamada se corto, pero la respuesta ya aparecio en el hilo y su burbuja dice
  // como acabo. Si salio, se quita tambien de la caja: ahi invita a mandarla otra vez.
  if (cortado) {
    const burbuja = mensajes.find(
      (m) => m.direccion === "saliente" && m.estado !== "pendiente" && m.texto === cortado.texto && Date.parse(m.marca_tiempo) > cortado.desde,
    );
    if (burbuja) {
      setCortado(null);
      setError(null);
      if (burbuja.estado !== "fallido" && texto.trim() === cortado.texto) setTexto("");
    }
  }

  useEffect(() => {
    const t = setInterval(() => setAhora(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Si la pagina se recargo, lo escrito vuelve a la caja. Lo que iba en camino vuelve
  // con la duda de si salio, y arriba se resuelve en cuanto aparece en el hilo.
  const enCamino = useRef<EnvioDudoso | null>(null);
  useEffect(() => {
    const borrador = leerBorrador(conversacionId);
    if (!borrador) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- el servidor no tiene sessionStorage: leerlo al pintar daria otro HTML
    setTexto(borrador.texto);
    if (!borrador.envio) return;
    setCortado(borrador.envio);
    setError(MENSAJE_SIN_CONFIRMAR);
  }, [conversacionId]);
  useEffect(() => {
    guardarBorrador(conversacionId, { texto, envio: enviando ? enCamino.current : cortado });
  }, [conversacionId, texto, cortado, enviando]);

  useVisibleWhatsAppRead(conversacionId, porLeer, canal.marcarLeida);

  // Bajar al final solo cuando hay un mensaje NUEVO (no cuando cambia la
  // palomita de uno que ya estaba: eso arrastraria a quien subio a leer). Se
  // alinea el hilo entero: con el final de la lista, el formulario lo tapaba.
  useEffect(() => {
    if (!ultimo || ultimoIdRef.current === ultimo.id) return;
    ultimoIdRef.current = ultimo.id;
    hiloRef.current?.scrollIntoView({ block: "end" });
  }, [ultimo]);

  // Con una respuesta en camino no se refresca: el refresco se forma detras y, si se
  // corta la red, Next recarga la pagina entera y se pierde lo escrito. Se hace al
  // acabar; tras un corte, con el siguiente aviso en vivo, que prueba que hay red.
  const envio = useRef({ enCurso: false, cortes: 0, falta: false });
  useEffect(() => {
    const e = envio.current;
    const acabo = e.enCurso && !enviando;
    e.enCurso = enviando;
    if (!acabo) return;
    if (error === MENSAJE_SIN_CONFIRMAR) e.cortes += 1;
    else if (e.falta) router.refresh();
    e.falta = false;
  }, [enviando, error, router]);

  // Cambios en vivo: mensajes nuevos o estados (entregado, leido) de esta
  // conversacion. Tras responder no hace falta refrescar a mano: la accion ya
  // revalida y realtime trae lo demas. Al conectarse tambien se refresca: lo que
  // llego mientras tanto, o con la app en segundo plano, no se vuelve a avisar.
  const { tablaMensajes, tablaConversaciones } = canal;
  useEffect(() => {
    const supabase = createClient();
    const controller = canalesGestionados(supabase);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const programar = () => {
      const { cortes } = envio.current;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (disposed || cortes !== envio.current.cortes) return;
        if (envio.current.enCurso) envio.current.falta = true;
        else router.refresh();
      }, 300);
    };
    const enVivo = `hilo:${tablaMensajes}:${conversacionId}`;
    const unregister = controller.registrar(enVivo, ({ vigente }) =>
      supabase
        .channel(enVivo)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: tablaMensajes, filter: `conversacion_id=eq.${conversacionId}` },
          () => {
            if (vigente()) programar();
          },
        )
        .on(
          "postgres_changes",
          // Al quitar la red, su fila se borra. Supabase no filtra los DELETE: puede llegar el de otra.
          { event: "*", schema: "public", table: tablaConversaciones, filter: `id=eq.${conversacionId}` },
          ({ eventType, old }) => {
            if (vigente() && (eventType !== "DELETE" || old.id === conversacionId)) programar();
          },
        )
        .subscribe((status) => {
          if (vigente() && status === "SUBSCRIBED") programar();
        }),
    );
    return () => {
      disposed = true;
      clearTimeout(timer);
      unregister();
    };
  }, [conversacionId, router, tablaMensajes, tablaConversaciones]);

  const enviar = () => {
    const limpio = texto.trim();
    if (!limpio || noCabe || enviando) return;
    // Sin mensajes a la vista no habria con que reconocerla: la duda se queda.
    const envio = { texto: limpio, desde: ultimo ? Date.parse(ultimo.marca_tiempo) : Number.MAX_SAFE_INTEGER };
    enCamino.current = envio;
    setError(null);
    setCortado(null);
    startEnviar(async () => {
      try {
        const r = await canal.responder({ conversacionId, texto: limpio });
        if (r.ok) setTexto("");
        else {
          setError(r.error);
          // Meta no contesto a tiempo: tampoco se sabe si salio.
          if (r.error === MENSAJE_SIN_CONFIRMAR) setCortado(envio);
        }
      } catch {
        // Se corto la llamada y pudo haber salido. Sin este catch React cambia
        // la pantalla por la de error y se pierde lo escrito.
        setError(MENSAJE_SIN_CONFIRMAR);
        setCortado(envio);
      }
    });
  };

  return (
    <div ref={hiloRef} className="flex min-w-0 scroll-mb-[calc(env(safe-area-inset-bottom)+0.5rem)] flex-col gap-4">
      <div className="sticky top-0 z-10 -mx-4 -mb-2 flex min-w-0 items-center gap-3 bg-[color:var(--bg)] px-4 pb-2 pt-[calc(env(safe-area-inset-top)+0.75rem)] md:pt-4">
        <BotonRegresar href="/chat" aria-label="Volver a tus mensajes" />
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold truncate">{nombre}</h1>
          <p className="text-xs text-[color:var(--fg-dim)] truncate">{numero}</p>
        </div>
        {/* Viendo los anteriores, o si no cargaron, no se ve lo que ha llegado: se borraria sin haberlo leido. */}
        {sePuedeBorrar && ultimo && !viendoAnteriores ? <OpcionesDeConversacion red={canal.red} conversacionId={conversacionId} hasta={ultimo.marca_tiempo} /> : null}
        {/* Con teclado: cada mensaje tiene su boton, y puede haber 300 antes de la caja. */}
        {viendoAnteriores || !sePuedeBorrar ? null : (
          <a href="#respuesta-whatsapp" className="sr-only text-sm font-semibold text-brand-texto focus:not-sr-only focus:shrink-0">
            Ir a la respuesta
          </a>
        )}
      </div>

      {viendoAnteriores ? null : (
        <p
          className={cn(
            "rounded-[var(--r-xl)] px-3 py-2 text-xs",
            puedeResponder
              ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100"
              : "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100",
          )}
          suppressHydrationWarning
        >
          {estadoCanal !== "activo" ? canal.avisos[estadoCanal] : ultimoEntranteAt ? canal.etiquetaVentana(ventana) : SIN_ESCRIBIR}
        </p>
      )}
      {estadoCanal === "desconectado" && !viendoAnteriores ? (
        <Link href="/vender/redes" prefetch={false} className={ENLACE}>
          Ir a Mis redes
        </Link>
      ) : null}

      {estadoCanal === "desconocido" && !viendoAnteriores ? <BotonActualizar mensaje={canal.avisos.desconocido} /> : null}

      {errorCarga ? (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 text-sm">
          <p className="text-[color:var(--danger)]">No se pudieron cargar los mensajes.</p>
          <button type="button" onClick={() => router.refresh()} className="min-h-12 font-semibold text-brand-texto">Reintentar</button>
        </div>
      ) : null}

      {anterioresDesde ? (
        <Link href={`${ruta}?antes=${encodeURIComponent(anterioresDesde)}`} prefetch={false} scroll={false} className={ENLACE}>
          Ver mensajes anteriores
        </Link>
      ) : null}

      <ol className="flex flex-col gap-2" aria-label="Mensajes">
        {mensajes.map((m) => {
          const saliente = m.direccion === "saliente";
          const borrado = Boolean(m.eliminado_at) || m.tipo === "deleted";
          const pendiente = m.estado === "pendiente";
          const haceMs = hidratado ? ahora - Date.parse(m.marca_tiempo) : 0;
          const suTexto = `mensaje-${m.id}`;
          return (
            // Al borrar el mensaje, el foco pasa a su hueco.
            <li key={m.id} tabIndex={-1} className={cn("group flex items-end gap-1", saliente && "flex-row-reverse")}>
              <div
                className={cn(
                  "max-w-[85%] rounded-[var(--r-xl)] px-3 py-2 text-sm whitespace-pre-wrap break-words",
                  saliente
                    ? cn(canal.burbuja, "text-white rounded-br-sm")
                    : "bg-[color:var(--sidebar-bg)] text-[color:var(--fg)] rounded-bl-sm",
                )}
              >
                <p id={suTexto} className={borrado ? "italic" : undefined}>{canal.textoDeMensaje(m)}</p>
                <p className={cn("mt-1 flex items-center justify-end gap-1 text-[10px]", saliente ? "text-white/80" : "text-[color:var(--fg-dim)]")}>
                  {m.editado_at && !borrado ? <span>Editado</span> : null}
                  <time dateTime={m.marca_tiempo}>{hidratado ? (viendoAnteriores ? diaYHoraFormatter : horaFormatter).format(new Date(m.marca_tiempo)) : " "}</time>
                  {saliente && !borrado ? <EstadoEnvio estado={m.estado} /> : null}
                </p>
                {saliente && m.estado === "fallido" && !borrado ? (
                  <p className="mt-1 text-[11px] text-red-100">No se envió: {canal.mensajeParaUsuario(m.error_codigo)}</p>
                ) : null}
                {saliente && pendiente && haceMs > ENVIO_NORMAL_MS && !borrado ? (
                  <p className="mt-1 text-[11px] text-white/80">{MENSAJE_SIN_CONFIRMAR}</p>
                ) : null}
              </div>
              {sePuedeBorrar && !borrado && !(pendiente && haceMs < EN_CAMINO_MS) ? (
                <BorrarMensaje red={canal.red} conversacionId={conversacionId} mensajeId={m.id} texto={canal.textoDeMensaje(m)} estado={m.estado} descritoPor={suTexto} />
              ) : null}
            </li>
          );
        })}
      </ol>

      {viendoAnteriores ? (
        <Link href={ruta} prefetch={false} scroll={false} className={ENLACE}>
          Ver los más recientes
        </Link>
      ) : (
        <form
          className="sticky bottom-[calc(env(safe-area-inset-bottom)+0.5rem)] flex flex-col gap-2 rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            enviar();
          }}
        >
          <label htmlFor="respuesta-whatsapp" className="sr-only">
            Escribe tu respuesta
          </label>
          {/* Sin maxLength: recortaria lo que se pega y se mandaria la mitad sin que nadie lo note. */}
          <textarea
            id="respuesta-whatsapp"
            name="texto"
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                enviar();
              }
            }}
            rows={2}
            disabled={!puedeResponder || enviando}
            placeholder={puedeResponder ? "Escribe tu respuesta…" : "No se puede responder ahora"}
            className="w-full resize-y rounded-lg border border-[color:var(--border)] bg-[color:var(--bg)] px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-60"
          />
          <div className="flex items-center justify-between gap-3">
            <p className={cn("text-xs", noCabe ? "text-[color:var(--danger)]" : "text-[color:var(--fg-dim)]")} aria-live="polite">
              {noCabe ? `${MENSAJE_DEMASIADO_LARGO} ` : null}
              {error && !noCabe ? <span className="text-[color:var(--danger)]">{error}</span> : `${largo}/${canal.maximo}`}
            </p>
            <Button type="submit" size="sm" loading={enviando} disabled={!puedeResponder || noCabe || !texto.trim()}>
              <Send className="h-4 w-4" aria-hidden="true" />
              Enviar
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
