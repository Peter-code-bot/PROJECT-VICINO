"use client";

import { SegmentedControl } from "glisse";
import { hapticSelection } from "@/lib/haptics";
import type { VistaDeSolicitudes } from "@/lib/solicitudes/request-navigation";

const VISTAS: Array<{ value: VistaDeSolicitudes; label: string }> = [
  { value: "cerca", label: "Cerca de ti" },
  { value: "mias", label: "Mis solicitudes" },
];

/** El mismo control que separa las secciones de Comunidades, con segmentos de 48 px. */
export function SelectorDeSolicitudes({ vista, onCambiar }: { vista: VistaDeSolicitudes; onCambiar: (vista: VistaDeSolicitudes) => void }) {
  return (
    <SegmentedControl
      aria-label="Qué solicitudes ver"
      items={VISTAS}
      value={vista}
      onValueChange={(valor) => {
        const siguiente = VISTAS.find(({ value }) => value === valor)?.value;
        if (!siguiente || siguiente === vista) return;
        void hapticSelection();
        onCambiar(siguiente);
      }}
      className="segmentos-vidrio vidrio-plano segmentos-grandes"
    />
  );
}
