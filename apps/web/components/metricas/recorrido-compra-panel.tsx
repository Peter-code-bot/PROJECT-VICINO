import { etiquetaCorte } from "@/lib/admin/actividad-panel";
import type { RecorridoCompraPanel as Corte } from "@/lib/admin/recorrido-compra-panel";

const formatos = new Intl.NumberFormat("es-MX");
const etiquetas = {
  sin_medicion: "Sin medición",
  cobertura_parcial: "Cobertura parcial",
  muestra_insuficiente: "Muestra insuficiente",
  error: "No disponible",
} as const;

export function RecorridoCompraPanel({ dato }: { dato: Corte }) {
  return (
    <section aria-labelledby="recorrido-compra-titulo" className="superficie-estadisticas space-y-3 rounded-2xl border border-border/55 bg-card p-4 sm:p-5">
      <h2 id="recorrido-compra-titulo" className="font-heading text-lg font-semibold">Quiero comprarlo</h2>
      <p className="text-sm text-muted-foreground">Cuentas externas únicas desde el botón de la ficha.</p>
      {"inicio" in dato && <p className="text-sm text-muted-foreground">{etiquetaCorte(dato.inicio, dato.fin)} · Ciudad de México</p>}
      {dato.estado === "disponible" ? (
        <dl className="grid gap-2 sm:grid-cols-3">
          {[
            { titulo: "Tocaron el botón", total: dato.tocaron },
            { titulo: "Intención registrada", total: dato.intencion },
            { titulo: "Abrieron el chat", total: dato.chat },
          ].map(({ titulo, total }) => (
            <div key={titulo} className="subdetalle-estadisticas rounded-xl border border-border/50 px-3 py-2">
              <dt className="text-sm text-muted-foreground">{titulo}</dt>
              <dd className="font-heading text-2xl font-semibold tabular-nums">{formatos.format(total)}</dd>
            </div>
          ))}
        </dl>
      ) : <p role="status" className="text-sm font-medium">{etiquetas[dato.estado]}</p>}
    </section>
  );
}
