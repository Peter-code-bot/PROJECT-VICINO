import { textoCertificacion, type ActivacionPanel } from "@/lib/admin/activacion-panel";
import { etiquetaCorte } from "@/lib/admin/actividad-panel";

const textoEstado = {
  sin_medicion: "Sin medición",
  cobertura_parcial: "Cobertura parcial",
  muestra_insuficiente: "Muestra insuficiente",
  error: "No disponible",
} as const;

const porcentaje = new Intl.NumberFormat("es-MX", { style: "percent", maximumFractionDigits: 1 });
const cuentas = new Intl.NumberFormat("es-MX");

export function ActivacionResumen({ dato }: { dato: ActivacionPanel }) {
  const semana = "inicio" in dato ? etiquetaCorte(dato.inicio, dato.fin) : null;
  const certificacion = "certificacion" in dato ? textoCertificacion(dato.certificacion) : null;

  return (
    <section aria-labelledby="activacion-titulo" className="superficie-estadisticas space-y-3 rounded-2xl border border-border/55 bg-card p-4 sm:p-5">
      <h2 id="activacion-titulo" className="font-heading text-lg font-semibold">Activación a 7 días</h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Cuentas externas nuevas que enviaron un mensaje o una intención de compra, o publicaron por primera vez, durante sus primeros siete días.
      </p>
      {semana && <p className="text-sm text-muted-foreground">Altas del {semana} · Ciudad de México</p>}
      {dato.estado === "disponible" ? (
        <div className="space-y-1">
          <p className="font-heading text-4xl font-semibold tracking-tight tabular-nums">{porcentaje.format(dato.activadas / dato.altas)}</p>
          <p className="text-sm text-muted-foreground">{cuentas.format(dato.activadas)} de {cuentas.format(dato.altas)} cuentas</p>
        </div>
      ) : <p role="status" className="text-sm font-medium">{textoEstado[dato.estado]}</p>}
      {certificacion && <p className="max-w-prose text-sm text-muted-foreground">{certificacion}</p>}
    </section>
  );
}
