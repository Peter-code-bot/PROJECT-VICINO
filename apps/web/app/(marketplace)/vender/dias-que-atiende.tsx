"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { DIAS_DE_LA_SEMANA, enLista, type DiasDeAtencion } from "@/lib/citas/dias-de-atencion";
import type { CitasPorDia } from "@/lib/citas/citas-por-venir";
import { cn } from "@/lib/utils";

interface DiasQueAtiendeProps {
  /** Los de la publicación que se edita; undefined si no se pudieron leer. */
  guardados?: DiasDeAtencion;
  /** Los de este formulario. Al editar, undefined mientras no se toquen: así no se mandan y los guardados se quedan. */
  elegidos: DiasDeAtencion | undefined;
  onElegir: (dias: DiasDeAtencion) => void;
  /** Al publicar no hay; null si no se pudieron contar. */
  citasPorDia?: CitasPorDia | null;
}

type Dia = (typeof DIAS_DE_LA_SEMANA)[number];

/** Las citas ya apartadas en un día que se apaga no se cancelan solas: aquí se lee cuántas son. */
function avisoDeCitas(apagados: readonly Dia[], citasPorDia: CitasPorDia | null | undefined): string | null {
  if (apagados.length === 0 || citasPorDia === undefined) return null;
  if (citasPorDia === null) {
    return "No pudimos ver si ya tienes citas los días que apagaste. Si las hay, se quedan apartadas: revísalas en «Mis citas».";
  }
  const conCitas = apagados.filter(({ dia }) => citasPorDia[dia]);
  const total = conCitas.reduce((suma, { dia }) => suma + (citasPorDia[dia] ?? 0), 0);
  if (total === 0) return null;
  const cuando = enLista(conCitas.map(({ nombre }) => nombre));
  return total === 1
    ? `Tienes 1 cita por venir en ${cuando}. Se queda apartada: si no puedes atenderla, cancélala en «Mis citas».`
    : `Tienes ${total} citas por venir en ${cuando}. Se quedan apartadas: si no puedes atenderlas, cancélalas en «Mis citas».`;
}

/** Los siete días, junto al horario de citas del formulario de publicar y editar. */
export function DiasQueAtiende({ guardados, elegidos, onElegir, citasPorDia }: DiasQueAtiendeProps) {
  const router = useRouter();
  const [reintentando, reintentar] = useTransition();
  const dias = elegidos === undefined ? guardados : elegidos;

  if (dias === undefined) {
    return (
      <div className="text-xs text-muted-foreground">
        <p role="alert">No pudimos leer los días que atiendes. Si guardas, se quedan como están.</p>
        <button type="button" disabled={reintentando} onClick={() => reintentar(() => router.refresh())}
          className="min-h-11 text-sm font-semibold text-brand-texto disabled:opacity-60">
          {reintentando ? "Reintentando…" : "Reintentar"}
        </button>
      </div>
    );
  }

  const encendido = ({ dia }: Dia) => dias === null || dias.includes(dia);
  const encendidos = DIAS_DE_LA_SEMANA.filter(encendido);
  const esElUnico = (dia: Dia) => encendidos.length === 1 && encendido(dia);
  const citas = avisoDeCitas(DIAS_DE_LA_SEMANA.filter((dia) => !encendido(dia)), citasPorDia);

  function alternar(tocado: Dia) {
    if (esElUnico(tocado)) return;
    const quedan = DIAS_DE_LA_SEMANA.filter((dia) => encendido(dia) !== (dia === tocado));
    onElegir(quedan.length === DIAS_DE_LA_SEMANA.length ? null : quedan.map(({ dia }) => dia));
  }

  return (
    <div className="space-y-1.5">
      {elegidos !== undefined && (
        <input type="hidden" name="appointment_days" value={encendidos.map(({ dia }) => dia).join(",")} />
      )}
      <div role="group" aria-labelledby="dias-que-atiendo" className="space-y-1.5">
        <p id="dias-que-atiendo" className="text-xs text-muted-foreground">Días que atiendo:</p>
        {/* Siete botones de 44 px seguidos caben en un teléfono de 360: los separa el círculo, que mide 40. */}
        <div className="-mx-1.5 flex flex-wrap">
          {DIAS_DE_LA_SEMANA.map((dia) => (
            <button key={dia.dia} type="button" aria-label={dia.nombre} aria-pressed={encendido(dia)}
              aria-disabled={esElUnico(dia)} onClick={() => alternar(dia)}
              className="flex h-11 w-11 items-center justify-center rounded-full">
              <span aria-hidden="true" className={cn(
                "flex h-10 w-10 items-center justify-center rounded-full border text-sm font-semibold transition-colors",
                encendido(dia) ? "border-transparent bg-primary text-primary-foreground dark:border-brand-hi" : "border-border text-muted-foreground",
              )}>
                {dia.letra}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div role="status" className="space-y-1 text-xs">
        <p className="text-muted-foreground">
          {encendidos.length === 1 ? "Deja al menos un día encendido." : "Apaga los días que no atiendes."}
        </p>
        {citas && <p className="font-medium text-foreground">{citas}</p>}
      </div>
    </div>
  );
}
