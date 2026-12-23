"use client";

import { useState, useEffect, useRef } from "react";
import { toast } from "sonner";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { useCerrarConEscape } from "@/hooks/use-cerrar-con-escape";
import { createClient } from "@/lib/supabase/client";
import { avisarCitaEnChat } from "@/app/(marketplace)/chat/actions";
import { X, ChevronLeft, ChevronRight, Check, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { diaAnterior, diaSiguiente, partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import {
  atiendeEl, DIAS_DE_LA_SEMANA, diaDeLaSemana, diaDelTurno, enPlural, REGLA_DE_DIAS, type DiasDeAtencion,
} from "@/lib/citas/dias-de-atencion";
import { leerDiasDeAtencion } from "@/lib/citas/leer-dias-de-atencion";
import { primerDiaConLugar } from "@/lib/citas/primer-dia-con-lugar";

interface AppointmentSchedulerProps {
  product: {
    id: string;
    titulo: string;
    creador_id: string;
    appointment_start_time: string;
    appointment_end_time: string;
    appointment_duration_minutes: number;
    /** Sin valor, no se pudieron leer: se ofrecen todos y la base decide. */
    appointment_days?: DiasDeAtencion;
  };
  open: boolean;
  onClose: () => void;
}

function fmt12(h: number, m: number) {
  const p = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${p}`;
}

/** «20:00» como lo dice su botón: «8:00 PM». */
function hora12(hora: string) {
  const [h, m] = hora.split(":").map(Number);
  return fmt12(h ?? 0, m ?? 0);
}

/** El único aviso que sigue valiendo al tocar otra hora u otro día: con otra podrían quedar dos citas. */
const SIN_CONFIRMAR = "No pudimos confirmar tu cita. Revisa tu conexión y vuelve a intentarlo con el mismo horario.";

const siSigueValiendo = (aviso: string | null) => (aviso === SIN_CONFIRMAR ? aviso : null);

const SIN_HORARIO = "Este servicio todavía no tiene horarios configurados. Escríbele al vendedor para acordar una hora.";

const UN_DIA = 24 * 60;

/** Los mismos que acepta la base (20261223235000), que deja uno mas por la madrugada del ultimo. */
const DIAS_PARA_AGENDAR = 180;

/** En minutos desde 1970, para comparar horas de dias distintos. */
interface Rato { desde: number; hasta: number }
interface Turno extends Rato { fecha: string; start: string; end: string; label: string }

/** Lo que distingue a un turno: puede haber dos a la 1:00, en dias seguidos. */
const cuandoEmpieza = (turno: Turno) => `${turno.fecha} ${turno.start}`;

const enMinutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));

/** Las 0:00 de ese dia, en los minutos de un rato. */
const ceroHoras = (fecha: string) => Date.parse(fecha) / 60_000;

/** Tambien si solo comparten una parte: pasa cuando cambian la duracion. */
const seEncima = (turno: Rato, citas: readonly Rato[]) => citas.some((cita) => cita.desde < turno.hasta && cita.hasta > turno.desde);

const masDias = (fecha: string, cuantos: number) => new Date(Date.parse(fecha) + cuantos * 86_400_000).toISOString().slice(0, 10);

const nombreDelDia = (fecha: string) =>
  new Date(fecha + "T12:00:00").toLocaleDateString("es-MX", { weekday: "long", day: "numeric" });

/** Con su mes: la hoja se abre sola en un dia, y puede ser de otro mes. */
const fechaCompleta = (fecha: string) =>
  new Date(fecha + "T12:00:00").toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });

const ESPERA_MS = 10_000;

/** Una peticion colgada ni contesta ni falla: pasado el plazo, cuenta como fallida. */
function aTiempo<T>(peticion: PromiseLike<T>): Promise<T> {
  let plazo: ReturnType<typeof setTimeout> | undefined;
  const vencido = new Promise<never>((_, rechazar) => {
    plazo = setTimeout(() => rechazar(new Error("sin respuesta")), ESPERA_MS);
  });
  return Promise.race([peticion, vencido]).finally(() => clearTimeout(plazo));
}

export function AppointmentScheduler({ product, open, onClose }: AppointmentSchedulerProps) {
  // El dia que se toco. Mientras no se toque ninguno, se ve el primero con lugar.
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  // Los ratos ya apartados de `dia`, el anterior y el siguiente; null si no se pudieron leer.
  const [lista, setLista] = useState<{ dia: string; ratos: Rato[] | null } | null>(null);
  // Si el dia mas proximo esta lleno, el siguiente con lugar: null si no hay ninguno, y sin `dia` si no se pudo buscar.
  const [busqueda, setBusqueda] = useState<{ dia?: string | null } | null>(null);
  // Los dias que atiende, si se supo que cambiaron con la hoja abierta.
  const [diasNuevos, setDiasNuevos] = useState<DiasDeAtencion | undefined>(undefined);
  // Cambia con cada «Reintentar», para volver a pedirla.
  const [intento, setIntento] = useState(0);
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  // Dia y hora de la cita recien guardada; vacio si no hay.
  const [success, setSuccess] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // El mes al que se movio el calendario; null si no se ha movido.
  const [mesElegido, setMonth] = useState<Date | null>(null);
  const supabase = createClient();

  // Genera los horarios disponibles a partir de la ventana del vendedor.
  //
  // Dos trampas que este bucle tenia:
  //
  //   1. Duracion 0 congelaba la pestaña. `?? 60` solo cubre null y undefined,
  //      no el cero, y la columna es un integer sin CHECK. Con dur = 0, `cur`
  //      nunca avanza, la condicion sigue siendo cierta, y el while empuja al
  //      array hasta agotar la memoria. La migracion 20260826210000 lo prohibe
  //      en la base; esta guarda cubre los datos que ya existieran.
  //
  //   2. Una ventana que cruza medianoche daba CERO horarios. 20:00 -> 02:00
  //      calcula end = 120 y cur = 1200, asi que el bucle no entra nunca. Es el
  //      caso natural de un antro, y estaba en la lista de pendientes.
  //
  // El tercer caso es ambiguo y se trata aparte: inicio == fin. Puede querer
  // decir "24 horas" o "sin configurar", y en produccion ya aparecio un
  // servicio con 00:00 -> 00:00 (detalle en Notion), que casi seguro es un
  // formulario enviado vacio. Generar 48 huecos ahi seria inventar
  // disponibilidad que el vendedor nunca ofrecio, asi que se devuelve vacio y la
  // interfaz lo dice.
  function getSlots(dia: string) {
    const result: Turno[] = [];
    const [sh, sm] = (product.appointment_start_time ?? "09:00").split(":").map(Number);
    const [eh, em] = (product.appointment_end_time ?? "18:00").split(":").map(Number);

    const rawDur = product.appointment_duration_minutes;
    const dur = Number.isFinite(rawDur) && (rawDur ?? 0) > 0 ? (rawDur as number) : 60;

    const start = (sh ?? 9) * 60 + (sm ?? 0);
    const rawEnd = (eh ?? 18) * 60 + (em ?? 0);

    if (rawEnd === start) return result;

    let cur = start;
    const end = rawEnd < start ? rawEnd + UN_DIA : rawEnd;
    const siguiente = diaSiguiente(dia);
    const cero = ceroHoras(dia);

    while (cur + dur <= end) {
      // El %24 es lo que hace utilizable el cruce de medianoche: pasada la
      // medianoche `cur` supera los 1440 minutos, y sin normalizar saldria una
      // hora "25:00" —invalida para la columna `time` de appointment_start— y
      // fmt12 la etiquetaria como PM cuando es la 1 de la mañana.
      const h = Math.floor(cur / 60) % 24;
      const m = cur % 60;
      const endMin = cur + dur;
      const eH = Math.floor(endMin / 60) % 24;
      const eM = endMin % 60;
      // Pasada la medianoche la cita ya es del dia siguiente: se guarda con esa fecha.
      const deMadrugada = cur >= UN_DIA;
      result.push({
        fecha: deMadrugada ? siguiente : dia,
        start: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
        end: `${String(eH).padStart(2, "0")}:${String(eM).padStart(2, "0")}`,
        desde: cero + cur,
        hasta: cero + endMin,
        label: `${fmt12(h, m)} - ${fmt12(eH, eM)}`,
      });
      cur += dur;
    }
    return result;
  }

  const dias = diasNuevos === undefined ? (product.appointment_days ?? null) : diasNuevos;

  /** Los de la jornada que empieza ese dia; ninguno si no se atiende. */
  const jornadaDe = (dia: string) => (atiendeEl(dias, dia) ? getSlots(dia) : []);

  // Los turnos que se ofrecen al elegir `dia`. Primero los de su madrugada: son
  // del horario de la noche anterior, que a esas horas ya no se puede elegir. Al
  // final, los de la madrugada siguiente.
  function turnosDe(dia: string): Turno[] {
    return [...jornadaDe(diaAnterior(dia)).filter((turno) => turno.fecha === dia), ...jornadaDe(dia)];
  }

  const ahora = partesEnPuebla(new Date().toISOString());
  const today = ahora.fecha;
  const proximos = Array.from({ length: DIAS_PARA_AGENDAR + 1 }, (_, i) => masDias(today, i));
  const ultimoDia = masDias(today, DIAS_PARA_AGENDAR);
  // De hoy, solo las horas que faltan.
  const porVenir = (turno: Turno) => cuandoEmpieza(turno) > `${ahora.fecha} ${ahora.hora}`;
  const masProximo = proximos.find((fecha) => turnosDe(fecha).some(porVenir));
  // El dia a la vista.
  const dia = selectedDate ?? (busqueda?.dia === undefined ? masProximo : busqueda.dia);
  // Los de la madrugada siguiente dicen su dia en el boton. Solo aqui: escribir una fecha es lento para cada dia del mes.
  const slots = !dia ? [] : turnosDe(dia).map((turno) =>
    turno.fecha === dia ? turno : { ...turno, label: `${turno.label} (${nombreDelDia(turno.fecha)})` });
  const disponibles = slots.filter(porVenir);
  // Los de ese dia, no los del que se vio antes: undefined mientras llegan, null si fallaron.
  const apartados = lista && lista.dia === dia ? lista.ratos : undefined;
  const revisando = apartados === undefined && disponibles.length > 0;
  // Sin saber que hay apartado, ninguno cuenta como libre.
  const ocupado = (slot: Rato) => !apartados || seEncima(slot, apartados);
  const elegido = slots.find((slot) => cuandoEmpieza(slot) === selectedSlot && !ocupado(slot));
  const buscando = open && !selectedDate && !busqueda && !!apartados && disponibles.length > 0 && disponibles.every(ocupado);
  const noSeBusco = !selectedDate && !!busqueda && busqueda.dia === undefined;

  // La RLS de appointments solo deja leer las citas propias: leyendo la tabla,
  // lo que aparto otra persona salia libre. get_booked_ranges da los ratos
  // apartados por todos, sin decir de quien son, de ese dia, el anterior y el siguiente.
  async function leerApartados(fecha: string): Promise<Rato[]> {
    const { data, error } = await supabase.rpc("get_booked_ranges", { p_product_id: product.id, p_date: fecha });
    if (!data) throw error;
    return data.map((a) => {
      const desde = ceroHoras(a.appointment_date) + enMinutos(a.appointment_start);
      const hasta = ceroHoras(a.appointment_date) + enMinutos(a.appointment_end);
      return { desde, hasta: hasta > desde ? hasta : hasta + UN_DIA };
    });
  }

  useEffect(() => {
    if (!open || !dia) return;
    let vigente = true;
    const terminar = (ratos: Rato[] | null) => {
      clearTimeout(plazo);
      // Si ya se ve otro dia, esta respuesta no es la suya.
      if (vigente) setLista({ dia, ratos });
    };
    // Un fallo no es «nada apartado»: se ofrecerian como libres los ya ocupados.
    const fallo = (motivo: unknown) => {
      if (vigente) console.error("[citas] no se pudieron leer los horarios ocupados:", motivo);
      terminar(null);
    };
    // Si la lista llega despues del plazo, sirve igual.
    const plazo = setTimeout(() => fallo("sin respuesta"), ESPERA_MS);
    leerApartados(dia).then(terminar, fallo);
    return () => {
      vigente = false;
      clearTimeout(plazo);
    };
  }, [open, dia, product.id, intento]);

  // Nadie ha tocado un dia y el mas proximo esta lleno: se busca el siguiente con lugar.
  useEffect(() => {
    if (!buscando || !dia) return;
    let vigente = true;
    primerDiaConLugar(
      proximos.filter((fecha) => fecha > dia),
      (fecha) => aTiempo(leerApartados(fecha)),
      (fecha, citas) => turnosDe(fecha).some((turno) => porVenir(turno) && !seEncima(turno, citas)),
    ).then((encontrado) => {
      if (vigente) setBusqueda({ dia: encontrado });
    }, (motivo: unknown) => {
      if (!vigente) return;
      console.error("[citas] no se pudo buscar otro día con lugar:", motivo);
      setBusqueda({});
    });
    return () => {
      vigente = false;
    };
    // Lo demas sale de estos: con las funciones aqui, buscaria otra vez en cada pintada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buscando, dia, product.id]);

  // Los ocupados tambien se olvidan: a esa lista le falta la cita recien guardada.
  function vaciar() {
    setSelectedDate(null);
    setSelectedSlot(null);
    setNotes("");
    setLista(null);
    setMonth(null);
  }

  // Con la cita guardada, la hoja queda lista para otra. A medias no se vacia:
  // al volver sigue en «Agendando...» y no se manda dos veces.
  function cerrar() {
    if (success) {
      setSuccess("");
      vaciar();
    }
    // Sin un dia elegido, al volver se abre otra vez en el primero con lugar, que pudo cambiar.
    if (!selectedDate) setMonth(null);
    setBusqueda(null);
    onClose();
  }

  // Se cierra sola a los 2 segundos de verse. Si se cierra antes, no cierra la que se abra despues.
  useEffect(() => {
    if (!open || !success) return;
    const cierre = setTimeout(cerrar, 2000);
    return () => clearTimeout(cierre);
    // cerrar es una funcion nueva en cada pintada: con ella aqui, el plazo empezaria de cero.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, success]);

  // Si al terminar de guardar la hoja ya no esta a la vista, el resultado se dice fuera de ella.
  const aLaVista = useRef(false);
  useEffect(() => {
    aLaVista.current = open;
    return () => {
      aLaVista.current = false;
    };
  }, [open]);

  function noSeAgendo(mensaje: string) {
    setLoading(false);
    setErrorMsg(mensaje);
    if (!aLaVista.current) toast.error(mensaje);
  }

  // Quien vende dejo de atender ese dia con la hoja abierta: el calendario lo apaga desde ya.
  function yaNoAtiende(turno: Turno) {
    const quitado = diaDelTurno(turno.fecha, turno.start, {
      empieza: product.appointment_start_time, termina: product.appointment_end_time,
    });
    noSeAgendo(`Ya no atiende los ${enPlural(quitado)}. Elige otro día.`);
    setSelectedSlot(null);
    setDiasNuevos((dias ?? DIAS_DE_LA_SEMANA.map((uno) => uno.dia)).filter((uno) => uno !== quitado));
    // Pudo quitar mas de uno. Si no se pueden leer, queda apagado al menos ese.
    void leerDiasDeAtencion(supabase, product.id).then((leidos) => {
      if (leidos !== undefined) setDiasNuevos(leidos);
    });
  }

  async function handleConfirm() {
    if (!elegido) return;
    // La lista ya esconde las horas pasadas, pero esta pudo pasar con la hoja abierta.
    const { fecha, hora } = partesEnPuebla(new Date().toISOString());
    if (cuandoEmpieza(elegido) <= `${fecha} ${hora}`) {
      setErrorMsg("Ese horario ya pasó. Elige otro.");
      setSelectedSlot(null);
      return;
    }
    setLoading(true);
    // Sin conexion o con la sesion vencida no hay usuario, y antes el boton no
    // hacia nada ni lo decia.
    const user = await aTiempo(supabase.auth.getUser()).then(({ data }) => data.user, () => null);
    if (!user) {
      noSeAgendo("No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar.");
      return;
    }
    const error = await aTiempo(
      supabase
        .from("appointments")
        .insert({
          product_id: product.id,
          buyer_id: user.id,
          seller_id: product.creador_id,
          appointment_date: elegido.fecha,
          appointment_start: elegido.start,
          appointment_end: elegido.end,
          notes: notes.trim() || null,
        })
        .select("id")
        .single(),
    ).then((respuesta) => respuesta.error, (motivo: unknown) => ({ code: "", motivo }));

    // La cita pudo guardarse y perderse la respuesta. Antes de decir que no, se
    // mira si ese turno ya es suyo: null si tampoco eso se pudo leer.
    const yaEsSuya = error && await aTiempo(
      supabase
        .from("appointments")
        .select("id")
        .eq("product_id", product.id)
        .eq("buyer_id", user.id)
        .eq("appointment_date", elegido.fecha)
        .eq("appointment_start", elegido.start)
        .eq("status", "confirmed")
        .limit(1),
    ).then(({ data }) => data && data.length > 0, () => null);

    // Antes era `if (error) return;`: el spinner se apagaba y no pasaba nada
    // mas. La persona pulsaba Confirmar, no veia ni exito ni fallo, y se
    // quedaba sin saber si tenia cita.
    if (error && !yaEsSuya) {
      console.error("[citas] no se pudo agendar:", error);
      if (error.code === "23505" && yaEsSuya === false) {
        noSeAgendo("Ese horario acaba de ocuparse. Elige otro.");
        setSelectedSlot(null);
        // Sale ocupado desde ya, y se vuelve a pedir la lista: pudo ocuparse mas de uno.
        setLista((actual) => (actual?.ratos ? { ...actual, ratos: [...actual.ratos, elegido] } : actual));
        setIntento((n) => n + 1);
      } else if ("message" in error && error.message.includes(REGLA_DE_DIAS)) {
        yaNoAtiende(elegido);
      } else if (error.code && error.code !== "23505") {
        noSeAgendo("No se pudo agendar la cita. Intenta de nuevo.");
      } else {
        // Nadie sabe si se guardo. Con otro horario podrian quedar dos citas; con
        // el mismo no: la base no lo repite, y ahi se ve si ya es suyo.
        noSeAgendo(SIN_CONFIRMAR);
      }
      return;
    }

    // El aviso a comprador y vendedor lo crea ahora el trigger
    // on_appointment_created_notify (migracion 20260826140000). El INSERT que
    // habia aqui escribia en `notifications` desde el navegador, y esa tabla no
    // tiene policy de INSERT: moria con 42501 en cada agendamiento, descartado
    // por un `await` sin comprobar. Nadie se entero nunca de una cita.

    setLoading(false);
    setErrorMsg(null);
    const cuando = `${nombreDelDia(elegido.fecha)} a las ${hora12(elegido.start)}`;
    if (aLaVista.current) {
      setSuccess(cuando);
    } else {
      // Ya se dice aqui: al volver a abrirla, la hoja no lo repite ni se cierra sola.
      vaciar();
      toast.success("¡Cita agendada!", { description: cuando });
    }

    // Item 99: dejar constancia en el chat. Va DESPUES y aparte a proposito.
    // La cita ya esta guardada y el trigger ya mando los avisos, asi que si
    // esto falla la persona no pierde nada: solo se queda sin el mensaje. Por
    // eso no se espera: con mala red puede no terminar.
    //
    // No se hace en el trigger de la base aunque parezca el sitio natural: su
    // `SET search_path TO ''` lo heredan los triggers anidados y el INSERT en
    // messages fallaria siempre. La razon larga esta en avisarCitaEnChat.
    const sinAviso = (motivo: unknown) => console.warn("[citas] no se pudo avisar en el chat:", motivo);
    void avisarCitaEnChat({
      sellerId: product.creador_id,
      productId: product.id,
      tituloProducto: product.titulo,
      fecha: elegido.fecha,
      hora: elegido.start,
    }).then((aviso) => {
      if (aviso?.error) sinAviso(aviso.error);
    }, sinAviso);
  }

  // Los horarios de quien vende, sin mirar los dias: ninguno si le falta llenarlos.
  const sinHorario = getSlots(today).length === 0;
  const month = mesElegido ?? new Date(`${dia ?? today}T12:00:00`);
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const firstDayOfWeek = new Date(month.getFullYear(), month.getMonth(), 1).getDay();
  // Adjust so Monday=0
  const startPad = firstDayOfWeek === 0 ? 6 : firstDayOfWeek - 1;
  const mesALaVista = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`;

  // Fija el scroll (y con el, el swipe de pestana de gestures.ts) mientras
  // esta abierto. Va antes del return temprano: es un hook.
  useBodyScrollLock(open);
  useCerrarConEscape(open, cerrar);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end justify-center" onClick={cerrar} data-modal-open="true">
      {/* Marca de modal: sin ella el cromo nativo de iOS (CromoNativo.swift) queda encima (P0 26-sep). */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Agendar cita"
        className="bg-card w-full sm:max-w-lg rounded-t-3xl max-h-[90vh] overflow-y-auto animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Handle bar */}
        <div className="flex justify-center pt-3 pb-1">
          <div className="w-10 h-1 rounded-full bg-muted-foreground/30" />
        </div>

        {/* Header */}
        <div className="px-5 pb-3 flex items-center justify-between">
          <h2 className="font-heading font-bold text-xl text-foreground truncate pr-4">
            Agendar {product.titulo}
          </h2>
          <button onClick={cerrar} className="w-8 h-8 rounded-full bg-muted flex items-center justify-center shrink-0">
            <X className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>

        {success ? (
          <div className="p-8 text-center space-y-3">
            <span className="text-4xl">✅</span>
            <h3 className="font-heading font-bold text-lg">¡Cita agendada!</h3>
            <p className="text-sm text-muted-foreground">{success}</p>
          </div>
        ) : (
          <>
            {/* Calendar */}
            <div className="px-5 pb-4">
              <div className="flex items-center justify-between mb-3">
                <button aria-label="Mes anterior" disabled={mesALaVista <= today.slice(0, 7)}
                  onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1))}
                  className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-sm font-semibold capitalize">
                  {month.toLocaleDateString("es-MX", { month: "long", year: "numeric" })}
                </span>
                <button aria-label="Mes siguiente" disabled={mesALaVista >= ultimoDia.slice(0, 7)}
                  onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1))}
                  className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed">
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-7 gap-1 mb-2">
                {["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map((d) => (
                  <span key={d} className="text-xs text-muted-foreground font-medium text-center">{d}</span>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1">
                {Array.from({ length: startPad }).map((_, i) => <div key={`p${i}`} />)}
                {Array.from({ length: daysInMonth }).map((_, i) => {
                  const day = i + 1;
                  const dateStr = `${mesALaVista}-${String(day).padStart(2, "0")}`;
                  const noSeOfrece = dateStr < today || dateStr > ultimoDia;
                  // Un dia que no atiende puede tener todavia horas de la noche anterior.
                  const noAtiende = !noSeOfrece && !atiendeEl(dias, dateStr) && !turnosDe(dateStr).some(porVenir);
                  const isSelected = dateStr === dia && !noAtiende;
                  const isToday = dateStr === today;
                  return (
                    <button key={day} disabled={noSeOfrece || noAtiende || loading}
                      aria-label={noAtiende ? `${day}, no atiende` : undefined}
                      onClick={() => { setSelectedDate(dateStr); setSelectedSlot(null); setErrorMsg(siSigueValiendo); }}
                      className={cn(
                        "w-full aspect-square rounded-xl text-sm font-medium transition-all",
                        noSeOfrece && "text-muted-foreground/30 cursor-not-allowed",
                        noAtiende && "text-muted-foreground line-through cursor-not-allowed",
                        isSelected && "bg-primary text-primary-foreground shadow-lg shadow-primary/30",
                        isToday && !isSelected && "ring-1 ring-primary/40",
                        !noSeOfrece && !noAtiende && !isSelected && "hover:bg-muted active:scale-95"
                      )}>
                      {day}
                    </button>
                  );
                })}
              </div>
              {dias && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span aria-hidden="true" className="font-medium line-through">31</span> No atiende
                </p>
              )}
            </div>

            {/* Time slots */}
            {!dia && (
              <p role="status" className="mx-5 border-t border-border py-4 text-sm text-muted-foreground">
                {sinHorario ? SIN_HORARIO : `No hay lugar en los próximos ${DIAS_PARA_AGENDAR} días. Escríbele al vendedor para acordar una fecha.`}
              </p>
            )}
            {dia && (
              <>
                <div className="border-t border-border mx-5 my-1" />
                <div className="px-5 py-4">
                  <h3 className="font-bold text-foreground mb-1">Franjas horarias disponibles</h3>
                  <p className="text-xs text-muted-foreground mb-4">
                    <span>({fechaCompleta(dia)})</span>
                    <span role="status">
                      {buscando ? " Buscando el siguiente día con lugar…" : revisando && " Revisando los horarios…"}
                    </span>
                  </p>
                  {slots.length === 0 && (
                    // Antes esto era un hueco mudo: la rejilla quedaba vacia sin
                    // explicar nada. Pasa cuando el vendedor no dejo configurado
                    // su horario (inicio == fin), que hoy le ocurre a un servicio
                    // real en produccion. Tambien si ese dia no atiende.
                    <p className="text-sm text-muted-foreground">
                      {sinHorario ? SIN_HORARIO : `No atiende los ${enPlural(diaDeLaSemana(dia))}. Elige otro día.`}
                    </p>
                  )}
                  {slots.length > 0 && disponibles.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      Ya no quedan horarios para hoy. Elige otro día.
                    </p>
                  )}
                  {(apartados === null || noSeBusco) && disponibles.length > 0 && (
                    <div className="text-sm text-muted-foreground">
                      <p role="alert">
                        {apartados === null ? "No pudimos revisar los horarios ocupados." : "Este día ya está lleno y no pudimos buscar otro."}
                      </p>
                      <button type="button" onClick={() => { setLista(null); setBusqueda(null); setIntento((n) => n + 1); }}
                        className="min-h-11 font-semibold text-brand-texto">
                        Reintentar
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2.5">
                    {/* Huecos del tamaño de cada horario: la hoja crece desde abajo, y sin
                        ellos el calendario se moveria bajo el dedo al llegar la lista. */}
                    {(revisando || buscando) && disponibles.map((slot) => (
                      <div key={cuandoEmpieza(slot)} aria-hidden="true"
                        className="rounded-full border border-transparent bg-muted/60 py-3 px-4 text-sm font-medium text-center motion-safe:animate-pulse">
                        <span className="invisible">{slot.label}</span>
                      </div>
                    ))}
                    {apartados && !buscando && disponibles.map((slot) => {
                      const isBooked = ocupado(slot);
                      const isSelected = slot === elegido;
                      return (
                        <button key={cuandoEmpieza(slot)} disabled={isBooked || loading}
                          onClick={() => {
                            // Con la hora ya elegida, el dia no se mueve solo.
                            setSelectedDate(dia);
                            setSelectedSlot(cuandoEmpieza(slot));
                            setErrorMsg(siSigueValiendo);
                          }}
                          className={cn(
                            "rounded-full py-3 px-4 text-sm font-medium text-center border transition-all",
                            isBooked && "border-border bg-muted/60 text-muted-foreground cursor-not-allowed",
                            isSelected && "border-transparent bg-primary text-primary-foreground font-semibold",
                            !isBooked && !isSelected && "border-border text-foreground hover:bg-muted"
                          )}>
                          {isBooked ? "Ocupado" : slot.label}
                        </button>
                      );
                    })}
                  </div>
                  {/* Legend */}
                  <div className="flex items-center gap-4 mt-4">
                    <span className="flex items-center gap-1.5 text-xs text-foreground">
                      <Check className="w-3.5 h-3.5" /> Tu selección
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <User className="w-3.5 h-3.5" /> Ocupado
                    </span>
                  </div>
                </div>
              </>
            )}

            {/* Notes */}
            {selectedSlot && (
              <div className="px-5 pb-4">
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Notas para el prestador del servicio..."
                  rows={3}
                  className="w-full bg-muted rounded-2xl p-4 text-sm text-foreground placeholder:text-muted-foreground/60 border-0 outline-none focus:ring-2 focus:ring-primary/30 resize-none"
                />
              </div>
            )}

            {/* Confirm button — sticky */}
            <div className="sticky bottom-0 bg-card pt-2 pb-5 px-5 border-t border-border/40">
              {errorMsg && (
                <p role="alert" className="mb-3 text-sm text-destructive">
                  {errorMsg}
                </p>
              )}
              <button onClick={handleConfirm}
                disabled={!elegido || loading}
                className="w-full rounded-full py-4 bg-primary text-primary-foreground font-semibold text-base disabled:opacity-50 disabled:cursor-not-allowed hover:bg-primary/90 transition-colors">
                {loading ? "Agendando..." : "Confirmar y Agendar"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
