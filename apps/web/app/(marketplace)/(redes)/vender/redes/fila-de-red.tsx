"use client";

import { useEffect, useId, useRef, useState, useTransition, type Ref } from "react";
import Link from "next/link";
import { AlertCircle, AlertTriangle, Check, ChevronDown, Loader2, MessageCircle, Pause, X } from "lucide-react";
import { IconoRed } from "@/components/profile/iconos-redes";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { conTope } from "@/lib/auth/con-tope";
import {
  NOMBRE_DE_RED,
  SIGUE_IGUAL,
  permisosDeRed,
  textoDeFallo,
  vistaDeConexion,
  type AccionDeRed,
  type AccionesDeRedes,
  type ConexionDeRed,
  type FormaDeSoltar,
  type RedConectable,
  type TonoDeEstado,
} from "@/lib/redes/estados-de-conexion";
import { sinLanzar } from "@/lib/sin-lanzar";
import { cn } from "@/lib/utils";
import { PreguntaDesconectar } from "./pregunta-desconectar";

/**
 * Alto mínimo y no fijo: con la letra del sistema al doble, el texto pasa a dos
 * renglones. Y `aria-disabled`, no `disabled`: mientras contesta, el foco se queda.
 */
export const BOTON =
  "inline-flex min-h-12 w-full flex-wrap items-center justify-center gap-x-2 rounded-2xl px-2 py-3 text-center text-sm font-semibold " +
  "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";
/** El texto junto a un icono: si una palabra no cabe a su lado, baja de renglón en vez de partirse. */
const JUNTO_A_UN_ICONO = "min-w-0 flex-1 basis-32";
/** Lleno: a esa red le falta algo. De contorno: se puede dejar como está. */
export const LLENO = "bg-brand text-white";
export const DE_CONTORNO = "border border-[color:var(--border)] bg-[color:var(--card-2)] text-[color:var(--fg)]";

export const GIRANDO = "shrink-0 animate-spin motion-reduce:animate-none";

const EN_CURSO: Record<AccionDeRed, string> = {
  conectar: "Conectando…",
  comprobar: "Comprobando…",
  desconectar: "Desconectando…",
  quitar: "Quitando…",
};

function IconoDeRed({ red }: { red: RedConectable }) {
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[color:var(--card-2)]">
      {red === "whatsapp" ? <MessageCircle className="h-5 w-5" aria-hidden /> : <IconoRed canal={red} className="h-5 w-5" />}
    </span>
  );
}

/** Cada tono tiene su forma, además de su color. Sin conectar no lleva: un aro vacío parece algo que se marca. */
function MarcaDeEstado({ tono }: { tono: TonoDeEstado }) {
  const disco = "flex h-5 w-5 shrink-0 items-center justify-center rounded-full";
  switch (tono) {
    case "bien":
      return <span className={cn(disco, "bg-brand text-white")} aria-hidden><Check className="h-3.5 w-3.5" strokeWidth={3} /></span>;
    case "atencion":
      return <AlertTriangle className="h-5 w-5 shrink-0 fill-[color:var(--warning)] text-brand-charcoal" aria-hidden />;
    case "pausa":
      return <span className={cn(disco, "bg-[color:var(--fg)] text-[color:var(--bg)]")} aria-hidden><Pause className="h-3 w-3 fill-current" /></span>;
    case "en_curso":
      return <Loader2 className={cn("h-5 w-5", GIRANDO)} aria-hidden />;
    case "neutro":
      return null;
  }
}

/** Por qué no se pudo, junto a lo que se tocó. */
export function AvisoDeRed({ texto, className, ref }: { texto: string; className?: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} role="alert" className={cn("scroll-mb-[calc(env(safe-area-inset-bottom)+0.5rem)] space-y-3 rounded-xl bg-[color:var(--card-2)] p-3", className)}>
      <p className="flex flex-wrap items-start gap-x-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--danger)]" aria-hidden />
        <span className={JUNTO_A_UN_ICONO}>{texto}</span>
      </p>
      <BotonActualizar mensaje={texto} />
    </div>
  );
}

export function FilaDeRed({ conexion, acciones, sePuedeConectar }: { conexion: ConexionDeRed; acciones: AccionesDeRedes; sePuedeConectar: boolean }) {
  const [recibida, setRecibida] = useState(conexion);
  const [actual, setActual] = useState(conexion);
  const [enCurso, setEnCurso] = useState<AccionDeRed | null>(null);
  const [error, setError] = useState<string | null>(conexion.aviso ?? null);
  const [nota, setNota] = useState<string | null>(null);
  const [abiertas, setAbiertas] = useState(false);
  const [confirmando, setConfirmando] = useState<FormaDeSoltar | null>(null);
  const [, empezar] = useTransition();
  const ocupadoRef = useRef(false);
  const cuidarFocoRef = useRef(false);
  const filaRef = useRef<HTMLLIElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const desconectarRef = useRef<HTMLButtonElement>(null);
  const quitarRef = useRef<HTMLButtonElement>(null);
  const idOpciones = useId();

  // Lo que acaba de mandar el servidor gana a lo que la fila ya sabía. El error se
  // queda mientras no llegue otro y el estado sea el mismo: nadie lo ha resuelto.
  if (recibida !== conexion) {
    setRecibida(conexion);
    setActual(conexion);
    // La pregunta era por la de antes: por la de ahora se vuelve a preguntar.
    if (conexion.paraQuitar !== actual.paraQuitar) setConfirmando(null);
    if (conexion.aviso || conexion.estado !== actual.estado) {
      setError(conexion.aviso ?? null);
      setNota(null);
    }
  }

  const { red } = actual;
  const nombre = NOMBRE_DE_RED[red];
  const vista = vistaDeConexion(red, actual.estado, sePuedeConectar, actual.siguenHasta);
  const { principal } = vista;
  const principalPide = principal.hace === "conectar" || principal.hace === "comprobar" ? principal.hace : null;
  const trabajando = enCurso !== null;

  const enfocarFila = () => filaRef.current?.querySelector<HTMLElement>("a, button")?.focus();

  // El botón que se tocó puede irse con el cambio de estado: el foco no sale de la fila.
  useEffect(() => {
    if (cuidarFocoRef.current && document.activeElement === document.body) enfocarFila();
    cuidarFocoRef.current = false;
  }, [actual]);

  // En la última red, el error puede quedar fuera de la pantalla.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  function pedir(accion: AccionDeRed) {
    if (ocupadoRef.current) return;
    ocupadoRef.current = true;
    setEnCurso(accion);
    setError(null);
    setNota(null);
    empezar(async () => {
      try {
        const pedida = accion === "quitar" ? acciones.quitar(red, actual.paraQuitar) : acciones[accion](red);
        const respuesta = await sinLanzar(conTope(pedida), textoDeFallo(accion, red));
        if ("error" in respuesta) {
          setError(respuesta.error);
          return;
        }
        if ("abierta" in respuesta) return;
        if (accion === "comprobar" && respuesta.conexion.estado === actual.estado) setNota(SIGUE_IGUAL);
        if (accion !== "comprobar") setAbiertas(false);
        cuidarFocoRef.current = true;
        setActual(respuesta.conexion);
        if (respuesta.conexion.aviso) setError(respuesta.conexion.aviso);
      } finally {
        ocupadoRef.current = false;
        setEnCurso(null);
        setConfirmando(null);
      }
    });
  }

  const preguntar = (como: FormaDeSoltar) => { if (!ocupadoRef.current) setConfirmando(como); };

  const quitar = actual.paraQuitar && (
    <button ref={quitarRef} type="button" aria-disabled={trabajando} onClick={() => preguntar("quitar")} className={cn(BOTON, DE_CONTORNO)}>
      Quitar y borrar
      <span className="sr-only"> {nombre}</span>
    </button>
  );

  return (
    <li ref={filaRef} className="p-4 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <IconoDeRed red={red} />
        <div className={JUNTO_A_UN_ICONO}>
          <h2 className="font-heading text-base font-semibold">{nombre}</h2>
          {actual.cuenta && <p>{actual.cuenta}</p>}
        </div>
      </div>

      <p role="status" className="mt-3 flex flex-wrap items-start gap-x-2 font-semibold">
        <MarcaDeEstado tono={vista.tono} />
        <span className={JUNTO_A_UN_ICONO}>
          <span className="sr-only">{nombre}: </span>
          {vista.etiqueta}
        </span>
      </p>
      <p className="mt-1">{vista.explicacion}</p>
      {vista.pasos.length > 0 && (
        <ol className="mt-2 list-decimal space-y-1 pl-[1.5em]">
          {vista.pasos.map(({ haz, nombre: donde }) => (
            <li key={donde}>
              {haz} <span className="font-semibold">{donde}</span>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-4 space-y-3">
        {principal.hace === "escribir" && (
          <Link href="/centro-de-ayuda" className={cn(BOTON, LLENO)}>
            {principal.texto}
            <span className="sr-only"> {principal.complemento}</span>
          </Link>
        )}
        {principalPide && (
          <button type="button" aria-disabled={trabajando} onClick={() => pedir(principalPide)} className={cn(BOTON, LLENO)}>
            {enCurso === principalPide && <Loader2 className={cn("h-4 w-4", GIRANDO)} aria-hidden />}
            {enCurso === principalPide ? EN_CURSO[principalPide] : principal.texto}
            <span className="sr-only"> {principal.complemento}</span>
          </button>
        )}
        {vista.conOpciones && (
          <button type="button" aria-expanded={abiertas} aria-controls={abiertas ? idOpciones : undefined}
            onClick={() => setAbiertas((estaban) => !estaban)} className={cn(BOTON, DE_CONTORNO)}>
            Opciones
            <span className="sr-only"> de {nombre}</span>
            <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none", abiertas && "rotate-180")} aria-hidden />
          </button>
        )}
        {vista.conOpciones && abiertas && (
          <div id={idOpciones} className="space-y-3">
            <h3 className="font-semibold">Permisos que diste</h3>
            <ul className="space-y-2">
              {permisosDeRed(actual.permisos).map(({ permiso, texto, dado }) => (
                <li key={permiso} className="flex items-start gap-2">
                  {dado
                    ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-texto" strokeWidth={3} aria-hidden />
                    : <X className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={3} aria-hidden />}
                  <span>{dado ? texto : `${texto} (falta)`}</span>
                </li>
              ))}
            </ul>
            {principalPide !== "comprobar" && (
              <button type="button" aria-disabled={trabajando} onClick={() => pedir("comprobar")} className={cn(BOTON, DE_CONTORNO)}>
                {enCurso === "comprobar" && <Loader2 className={cn("h-4 w-4", GIRANDO)} aria-hidden />}
                {enCurso === "comprobar" ? EN_CURSO.comprobar : "Comprobar de nuevo"}
                <span className="sr-only"> {nombre}</span>
              </button>
            )}
            <button ref={desconectarRef} type="button" aria-disabled={trabajando} onClick={() => preguntar("desconectar")} className={cn(BOTON, DE_CONTORNO)}>
              Desconectar
              <span className="sr-only"> {nombre}</span>
            </button>
            {quitar}
          </div>
        )}
        {actual.estado === "desconectado" && quitar}
      </div>

      {error && <AvisoDeRed ref={errorRef} texto={error} className="mt-3" />}
      <div role="status">
        {enCurso && <span className="sr-only">{EN_CURSO[enCurso]} {nombre}</span>}
        {nota && <p className="mt-3">{nota}</p>}
      </div>

      {([["desconectar", desconectarRef], ["quitar", quitarRef]] as const).map(([como, suBoton]) => (
        <PreguntaDesconectar key={como} como={como} red={red} cuenta={actual.cuenta} abierta={confirmando === como} soltando={enCurso === como}
          sePuedeConectar={sePuedeConectar} seBorra={actual.seBorra}
          onCerrar={() => setConfirmando(null)} onConfirmar={() => pedir(como)}
          restaurarFoco={() => (suBoton.current ? suBoton.current.focus() : enfocarFila())} />
      ))}
    </li>
  );
}
