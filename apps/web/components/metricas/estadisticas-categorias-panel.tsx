import { Inbox, LayoutGrid, Package } from "lucide-react";
import { IconoBuscar } from "@/components/vidrio/iconos";
import { etiquetaCorte } from "@/lib/admin/actividad-panel";
import { rankingsDeCategorias, type EstadisticasCategorias } from "@/lib/admin/estadisticas-categorias";

const numero = new Intl.NumberFormat("es-MX");
const grupos = ["inicio", "buscadas", "solicitadas", "publicadas"] as const;
const iconos = { inicio: LayoutGrid, buscadas: IconoBuscar, solicitadas: Inbox, publicadas: Package };

export function EstadisticasCategoriasPanel({ datos, error }: { datos?: EstadisticasCategorias; error?: boolean }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Hasta 7 días completos · Ciudad de México</p>
      {grupos.map(clave => {
        const ranking = rankingsDeCategorias[clave];
        const corte = datos?.[clave];
        const Icono = iconos[clave];
        return (
          <section key={clave} aria-labelledby={`categorias-${clave}`} className="superficie-estadisticas space-y-2 rounded-2xl border border-border/40 bg-card p-3.5">
            <div className="flex items-center gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted/65 text-fg">
                <Icono aria-hidden="true" className="size-4.5" />
              </span>
              <h2 id={`categorias-${clave}`} className="font-heading text-lg font-semibold text-fg">{ranking.titulo}</h2>
            </div>
            <p className="text-sm text-muted-foreground">{ranking.detalle}</p>
            {error ? <p role="status" className="text-sm text-muted-foreground">No se pudieron cargar los rankings.</p>
              : corte?.estado === "disponible" ? (
                <>
                  <p className="text-xs text-muted-foreground">{etiquetaCorte(corte.inicio, corte.fin)}</p>
                  {corte.filas.length > 0 ? (
                    <ol aria-label={ranking.titulo} className="filas-estadisticas divide-y divide-border/40">
                      {corte.filas.map(({ categoria, slug, total }) => (
                        <li key={slug} className="flex min-h-12 items-center gap-3 py-2 text-sm">
                          <span className="min-w-0 flex-1 break-words font-medium">{categoria}</span>
                          <span className="text-right tabular-nums">
                            <strong className="font-heading text-lg font-semibold text-fg">{numero.format(total)}</strong>{" "}
                            <span className="text-xs text-muted-foreground">{ranking.unidad}</span>
                          </span>
                        </li>
                      ))}
                    </ol>
                  ) : <p role="status" className="text-sm text-muted-foreground">Sin cifras publicables en el corte.</p>}
                </>
              ) : <p role="status" className="text-sm text-muted-foreground">{corte?.estado === "recopilando" ? "Recopilando el primer día completo." : "Sin medición para este corte."}</p>}
          </section>
        );
      })}
    </div>
  );
}
