import { CANALES, type Canal } from "@/lib/publicaciones/enlace-de-canal";
import type { VisitasPorCanal } from "./lecturas";

const DE_DONDE: Record<Canal, string> = {
  instagram: "De Instagram",
  facebook: "De Facebook",
  whatsapp: "De WhatsApp",
  impreso: "De lo impreso",
  otro: "De otro lugar",
};

/** "Instagram 6, Impreso 1", de más a menos. */
const resumen = (canales: VisitasPorCanal["canales"]) =>
  CANALES.filter(({ id }) => canales[id])
    .sort((a, b) => (canales[b.id] ?? 0) - (canales[a.id] ?? 0))
    .map(({ id, nombre }) => `${nombre} ${canales[id]}`)
    .join(", ");

/** Por cuál de los enlaces de «Enlace y QR» llegó la gente. Son totales: de quién fue cada visita no se guarda. */
export function VisitasPorCanalDeMisEnlaces({ visitas, recarga }: { visitas: VisitasPorCanal | null; recarga: string }) {
  return (
    <section className="space-y-3" aria-labelledby="visitas-por-canal">
      <h2 id="visitas-por-canal" className="text-sm font-medium">De dónde llegaron a tus publicaciones (últimos 30 días)</h2>
      {!visitas ? (
        <p className="text-xs text-destructive" role="status">No pudimos cargar de dónde llegaron ahora. {recarga}.</p>
      ) : visitas.publicaciones.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Todavía no contamos visitas por tus enlaces. En cada publicación, «Enlace y QR» te da uno para Instagram, Facebook, WhatsApp o para imprimir.
        </p>
      ) : (
        <>
          <ul className="space-y-1 text-sm">
            {CANALES.filter(({ id }) => visitas.canales[id]).map(({ id }) => (
              <li key={id}>{DE_DONDE[id]}: <strong className="font-semibold">{visitas.canales[id]}</strong></li>
            ))}
          </ul>
          <h3 className="text-xs font-medium text-muted-foreground">Tus publicaciones con más visitas por enlace</h3>
          <ul className="space-y-1 text-sm">
            {visitas.publicaciones.map(({ id, titulo, canales }) => (
              <li key={id} className="break-words"><span className="font-medium">{titulo}</span>: {resumen(canales)}</li>
            ))}
          </ul>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Cuenta a cada persona una vez al día por publicación, y solo a quien llegó por un enlace o un QR de «Enlace y QR». Es un total: no dice quién fue.
      </p>
    </section>
  );
}
