import { etiquetaCorte } from "@/lib/admin/actividad-panel";
import type { RespuestaConsultasPanel as CorteRespuesta } from "@/lib/admin/respuesta-consultas-panel";

const textoEstado = {
  sin_medicion: "Sin medición",
  muestra_insuficiente: "Muestra insuficiente",
  error: "No disponible",
} as const;

const porcentaje = new Intl.NumberFormat("es-MX", { style: "percent", maximumFractionDigits: 1 });
const cuentas = new Intl.NumberFormat("es-MX");

function formatoMediana(minutos: number) {
  if (minutos < 60) return `${cuentas.format(minutos)} min`;
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return resto === 0 ? `${cuentas.format(horas)} h` : `${cuentas.format(horas)} h ${cuentas.format(resto)} min`;
}

export function RespuestaConsultasPanel({ dato }: { dato: CorteRespuesta }) {
  const semana = "inicio" in dato ? etiquetaCorte(dato.inicio, dato.fin) : null;

  return (
    <section aria-labelledby="respuesta-consultas-titulo" className="superficie-estadisticas space-y-3 rounded-2xl border border-border/55 bg-card p-4 sm:p-5">
      <h2 id="respuesta-consultas-titulo" className="font-heading text-lg font-semibold">Respuesta a consultas en 24 h</h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Primeras consultas externas en chat que reciben respuesta humana del vendedor dentro de las 24 horas siguientes.
      </p>
      {semana && <p className="text-sm text-muted-foreground">Consultas del {semana} · Ciudad de México</p>}
      {dato.estado === "disponible" ? (
        <div className="space-y-1">
          <p className="font-heading text-4xl font-semibold tracking-tight tabular-nums">
            {porcentaje.format(dato.respondidas / dato.consultas)}
          </p>
          <p className="text-sm text-muted-foreground">
            {cuentas.format(dato.respondidas)} de {cuentas.format(dato.consultas)} consultas
            {dato.mediana_minutos !== null ? ` · Mediana ${formatoMediana(dato.mediana_minutos)}` : ""}
          </p>
        </div>
      ) : <p role="status" className="text-sm font-medium">{textoEstado[dato.estado]}</p>}
    </section>
  );
}
