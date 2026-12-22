"use client";
import { useCallback, type ReactNode } from "react";
import type { DecimalesRejilla, PrecisionUbicacion } from "@/lib/geo/ubicacion-publica";
import LocationPicker, { type LocationSelection } from "./location-picker";
interface DeliveryMapProps {
  onLocationChange: (lat: number, lng: number, address: string) => void;
  onRadiusChange?: (km: number) => void;
  initialLat?: number;
  initialLng?: number;
  initialRadius?: number;
  showRadiusControl?: boolean;
  showRadiusPreview?: boolean;
  showMapInitially?: boolean;
  /** GEO-PUB-EXACT: ver LocationPicker. */
  precision?: PrecisionUbicacion;
  decimalesAproximada?: DecimalesRejilla;
  initialAddress?: string;
  controlEntreBuscadorYMapa?: ReactNode;
}
/** Adapts the legacy product form contract; the shared picker uses null for absence. */
export default function DeliveryMap({ onLocationChange, ...props }: DeliveryMapProps) {
  const change = useCallback((value: LocationSelection | null) => {
    onLocationChange(value?.lat ?? 0, value?.lng ?? 0, value?.address ?? "");
  }, [onLocationChange]);
  return <LocationPicker {...props} onChange={change} placeholder="Busca una ubicación…" />;
}
