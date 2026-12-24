import { leerConfianza, type CuentaConConfianza } from "@/lib/perfil/confianza";
import { SellerBadge } from "@/components/shared/seller-badge";
import { SelloVerificado } from "@/components/shared/sello-verificado";

interface InsigniasDeConfianzaProps {
  cuenta: CuentaConConfianza | null | undefined;
  /** Con el nombre del nivel. Sin él queda solo el dibujo, para tarjetas chicas. */
  showLabel?: boolean;
}

/**
 * Lo que va junto al nombre de una cuenta: el sello de identidad, si la tiene
 * aprobada, y el nivel que ganó. Con el sello no se enseña «Nuevo»: no añade
 * nada y lo contradice.
 */
export function InsigniasDeConfianza({ cuenta, showLabel = true }: InsigniasDeConfianzaProps) {
  const { verificada, nivel } = leerConfianza(cuenta);
  return (
    <>
      {verificada && <SelloVerificado className={showLabel ? "h-4 w-4" : "h-3.5 w-3.5"} />}
      {(!verificada || nivel !== "nuevo") && <SellerBadge level={nivel} showLabel={showLabel} size="sm" />}
    </>
  );
}
