"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { fechaGrafica, type ActividadPanel, type PeriodoActividad, type RangoActividad } from "@/lib/admin/actividad-panel";
import { InfoMetrica } from "./info-metrica";

type Metrica = "activos" | "visitas";
const formato = new Intl.NumberFormat("es-MX");
const diaLargo = new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const diaCorto = new Intl.DateTimeFormat("es-MX", { weekday: "short", timeZone: "UTC" });
const corte = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });

function destino(rango: RangoActividad, periodo: number) {
  return `/admin?vista=${rango}&desfase=${periodo}`;
}

export function HistorialActividad({ datos, periodo, estado }: {
  datos: ActividadPanel | null;
  periodo: PeriodoActividad;
  estado: "disponible" | "requiere_verificacion" | "error";
}) {
  const [metrica, setMetrica] = useState<Metrica>("activos");
  const etiquetaMetrica = useId();
  const etiquetaPeriodo = useId();
  const router = useRouter();
  const mensual = periodo.rango === "mensual";
  const dias = datos?.dias ?? [];
  const valores = dias.flatMap(dia => dia[metrica] === null ? [] : [dia[metrica]]);
  const maximo = Math.max(0, ...valores);
  const picos = maximo > 0 ? dias.filter(dia => dia[metrica] === maximo) : [];
  const pico = picos.at(0);
  const primero = dias.at(0);
  const ultimo = dias.at(-1);

  return (
    <section className="space-y-3" aria-labelledby="historial-actividad">
      <div className="flex items-center justify-between gap-2">
        <h2 id="historial-actividad" className="text-xl font-heading font-semibold">Historial de actividad</h2>
        <InfoMetrica titulo="Historial de actividad">
          Activos son cuentas con al menos una acción registrada, como publicar, escribir o guardar. Visitas son cuentas con sesión iniciada. Se excluyen cuentas internas y se ocultan los grupos pequeños. Horario de Ciudad de México.
        </InfoMetrica>
      </div>
      <div className="space-y-3 rounded-2xl border border-border/55 bg-card p-3 sm:p-4">
        <nav aria-label="Vista del historial" className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
          {(["semanal", "mensual"] as const).map(rango => (
            <Link
              key={rango}
              href={destino(rango, rango === periodo.rango ? periodo.desplazamiento : 0)}
              scroll={false}
              prefetch={false}
              aria-current={rango === periodo.rango ? "true" : undefined}
              className="grid min-h-11 place-items-center rounded-lg px-2 text-sm font-medium text-muted-foreground aria-[current=true]:bg-card aria-[current=true]:text-fg aria-[current=true]:shadow-sm"
            >
              {rango === "semanal" ? "Semanal" : "Mensual"}
            </Link>
          ))}
        </nav>
        <div className="grid gap-2 min-[400px]:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            <span id={etiquetaMetrica}>Métrica</span>
            <select
              aria-labelledby={etiquetaMetrica}
              value={metrica}
              onChange={(event) => setMetrica(event.target.value === "visitas" ? "visitas" : "activos")}
              className="min-h-11 w-full rounded-xl border border-border bg-card px-2 text-base text-fg sm:text-sm"
            >
              <option value="activos">Usuarios activos</option>
              <option value="visitas">Visitas con sesión</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            <span id={etiquetaPeriodo}>{mensual ? "Mes" : "Semana"}</span>
            <select
              aria-labelledby={etiquetaPeriodo}
              value={periodo.desplazamiento}
              onChange={(event) => router.push(destino(periodo.rango, Number(event.target.value)), { scroll: false })}
              className="min-h-11 w-full rounded-xl border border-border bg-card px-2 text-base text-fg sm:text-sm"
            >
              {periodo.opciones.map((opcion, indice) => <option key={opcion} value={indice}>{opcion}</option>)}
            </select>
          </label>
        </div>
        {estado !== "disponible" || valores.length === 0 ? (
          <p role="status" className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">
            {estado === "requiere_verificacion"
              ? "Verifica tu sesión con un segundo factor para consultar el historial."
              : estado === "error" ? "No se pudo consultar el historial." : "Sin cifras publicables para este periodo."}
          </p>
        ) : (
          <>
            <figure className="space-y-2" aria-label={metrica === "activos" ? "Usuarios activos por día" : "Visitas con sesión por día"}>
              <ol
                className={mensual ? "grid gap-0.5" : "grid gap-1.5"}
                style={{ gridTemplateColumns: `repeat(${dias.length},minmax(0,1fr))` }}
                aria-hidden="true"
              >
                {dias.map(dia => {
                  const valor = dia[metrica];
                  const pico = valor === maximo && maximo > 0;
                  return (
                    <li key={dia.dia} className="flex min-w-0 flex-col items-center gap-1 text-xs text-muted-foreground">
                      <div className="flex h-28 w-full flex-col items-center justify-end gap-1 border-b border-border/65 pb-1">
                        {!mensual && <span className="tabular-nums">{valor ?? "—"}</span>}
                        <span
                          className={pico ? "w-full max-w-8 rounded-t-sm bg-fg" : "w-full max-w-8 rounded-t-sm bg-fg/30"}
                          style={{ height: valor === null ? 0 : Math.max(2, valor / Math.max(1, maximo) * 76) }}
                        />
                      </div>
                      {!mensual && <time dateTime={dia.dia}>{diaCorto.format(fechaGrafica(dia.dia))}</time>}
                    </li>
                  );
                })}
              </ol>
              {mensual && primero && ultimo && (
                <div className="flex justify-between text-xs text-muted-foreground" aria-hidden="true">
                  <span>{corte.format(fechaGrafica(primero.dia))}</span>
                  <span>{corte.format(fechaGrafica(ultimo.dia))}</span>
                </div>
              )}
              <figcaption className="rounded-xl bg-muted p-3 text-sm">
                <p className="font-semibold">{metrica === "activos" ? "Día con más actividad registrada" : "Día con más visitas registradas"}</p>
                <p className="text-muted-foreground">
                  {!pico ? "Sin un día destacado" : `${picos.length === 1 ? diaLargo.format(fechaGrafica(pico.dia)) : `${picos.length} días empatados`} · ${formato.format(maximo)} cuentas`}
                </p>
                {periodo.parcial && ultimo && <p className="mt-1 text-xs text-muted-foreground">Corte al {corte.format(fechaGrafica(ultimo.dia))}</p>}
              </figcaption>
            </figure>
            <details className="text-sm">
              <summary className="min-h-11 cursor-pointer py-3 font-medium">Ver cifras por día</summary>
              <dl className="divide-y divide-border/55">
                {dias.map(dia => (
                  <div key={dia.dia} className="flex items-baseline justify-between gap-2 py-2">
                    <dt><time dateTime={dia.dia}>{diaLargo.format(fechaGrafica(dia.dia))}</time></dt>
                    <dd className="text-right text-muted-foreground tabular-nums">{dia[metrica] === null ? "Sin cifra" : formato.format(dia[metrica])}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </>
        )}
      </div>
    </section>
  );
}
