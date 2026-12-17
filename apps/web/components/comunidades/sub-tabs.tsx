"use client";

import { SegmentedControl, type SegmentedControlItem } from "glisse";
import { cn } from "@/lib/utils";
import { hapticSelection } from "@/lib/haptics";

export type SubTabComunidades = "muro" | "mias" | "descubrir";

interface SubTabsProps {
  active: SubTabComunidades;
  onChange: (tab: SubTabComunidades) => void;
  /** Cuantas solicitudes pendientes tengo, para el numero en "Mis comunidades". */
  pendientes?: number;
  /** Guest previews use the same tabs with 48px touch targets. */
  largeTargets?: boolean;
}

const TABS: Array<{ id: SubTabComunidades; label: string }> = [
  { id: "muro", label: "Muro" },
  { id: "mias", label: "Mis comunidades" },
  { id: "descubrir", label: "Descubrir" },
];

const esSubTab = (valor: string): valor is SubTabComunidades =>
  TABS.some((tab) => tab.id === valor);

/** Las opciones del control, con el numero de pendientes junto a "Mis comunidades". */
export function segmentosDeComunidades(pendientes: number): SegmentedControlItem[] {
  return TABS.map((tab) => ({
    value: tab.id,
    label:
      tab.id === "mias" && pendientes > 0 ? (
        <>
          {tab.label}
          {/* En linea y no en una esquina: glisse dibuja la etiqueta dos veces
              (la segunda solo se ve a traves de la lente), y un numero
              posicionado en absoluto caeria en otro sitio en la copia. Rojo
              como los demas contadores de la app: nada de verde en la capsula. */}
          <span
            className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold leading-none text-white"
            aria-label={`${pendientes} solicitudes pendientes`}
          >
            {pendientes > 99 ? "99+" : pendientes}
          </span>
        </>
      ) : (
        tab.label
      ),
  }));
}

/**
 * Selector secundario del feed de comunidades (decision 9): el control
 * segmentado de glisse (spec Liquid Glass de Javier, 22-nov-2026), cuyo pulgar
 * se eleva en una lente al sostenerlo o arrastrarlo. A proposito distinto de
 * los tabs del home, que son texto extrabold de 19 px: dos filas de tabs
 * identicos se leerian como un solo nivel.
 *
 * Va sobre el fondo de la pagina, asi que su vidrio no desenfoca
 * (.vidrio-plano): no gasta una de las tres capas de la pantalla.
 */
export function SubTabs({ active, onChange, pendientes = 0, largeTargets = false }: SubTabsProps) {
  return (
    <SegmentedControl
      aria-label="Secciones de comunidades"
      items={segmentosDeComunidades(pendientes)}
      value={active}
      onValueChange={(valor) => {
        if (valor === active || !esSubTab(valor)) return;
        void hapticSelection();
        onChange(valor);
      }}
      className={cn("segmentos-vidrio vidrio-plano", largeTargets && "segmentos-grandes")}
    />
  );
}
