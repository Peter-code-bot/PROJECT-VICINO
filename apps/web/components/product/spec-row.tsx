import type { ReactNode } from "react";
import { formatRelativeTime } from "@vicino/shared";
import { formatProductCondition } from "@/lib/product-condition";

interface SpecRowProps {
  estado: string | null;
  /** Vacio = no se sabe como se entrega: la celda no sale. */
  deliveryLabel: string;
  createdAt: string;
  /**
   * Free-text color. Pattern B (MP#08 #3): the COLOR column appears only
   * when color has a value AND the listing is a producto. Optional cells
   * take space only when populated; the publication date remains.
   */
  color?: string | null;
  /**
   * Services have no physical condition or color. For products, omit either
   * cell when its value is absent and share the row across the remaining cells.
   */
  tipo?: string | null;
}

interface SpecCellProps {
  label: string;
  value: ReactNode;
}

function SpecCell({ label, value }: SpecCellProps) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1 text-center">
      <span className="w-full wrap-anywhere text-[10px] uppercase tracking-wider text-fg-muted">
        {label}
      </span>
      <span className="w-full wrap-anywhere text-sm font-semibold leading-tight text-fg max-[360px]:text-xs">{value}</span>
    </div>
  );
}

export function SpecRow({ estado, deliveryLabel, createdAt, color, tipo }: SpecRowProps) {
  const isService = tipo === "servicio";
  const colorTrimmed = color?.trim() ?? "";
  const hasCondition = !isService && Boolean(estado?.trim());
  const hasColor = !isService && colorTrimmed.length > 0;

  // En un teléfono, una de cuatro celdas da para unas nueve letras: «Anaranjado» se partía en dos renglones.
  const deDosEnDos = hasCondition && hasColor && Boolean(deliveryLabel) && colorTrimmed.split(/\s+/).some((palabra) => palabra.length > 8);

  return (
    // Con cuatro celdas, «paquetería» no cabe en un teléfono de 360 px sin quitarle aire a la fila,
    // y a 375 cabe por menos de un píxel. El número lleva uno de más: `max-[376px]` es «menos de 376».
    <div
      className={`grid grid-cols-[repeat(auto-fit,minmax(min(100%,3rem),1fr))] gap-2 rounded-[var(--r-lg)] product-card-custom p-3 max-[376px]:gap-x-1 max-[376px]:px-2${deDosEnDos ? " max-[431px]:grid-cols-2 max-[431px]:gap-y-3" : ""}`}
    >
      {hasCondition && (
        <SpecCell label="ESTADO" value={formatProductCondition(estado)} />
      )}
      {hasColor && <SpecCell label="COLOR" value={colorTrimmed} />}
      {deliveryLabel && <SpecCell label="ENTREGA" value={deliveryLabel} />}
      {/* «hace 5 minutos» puede ser ya 6 cuando el telefono hidrata: no es un error. */}
      <SpecCell
        label="PUBLICADO"
        value={<time suppressHydrationWarning dateTime={createdAt}>{formatRelativeTime(createdAt)}</time>}
      />
    </div>
  );
}
