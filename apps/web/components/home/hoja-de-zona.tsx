"use client";

import { useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useMuroSesion } from "@/components/auth/muro-sesion";

const ChangeLocationSheet = dynamic(() => import("./change-location-sheet").then((m) => m.ChangeLocationSheet), { ssr: false });

const PEDIDA = "vicino:elegir-zona";

/**
 * La hoja para elegir zona, abierta desde cualquier pantalla con <ElegirZona />. Va en el marco
 * de la app y no junto al botón: al elegir, la zona se aplica en el acto y la pantalla que la
 * pidió («Activa tu ubicación») desaparece; si la hoja fuera suya, se cerraría antes de ajustar la distancia.
 */
export function HojaDeZona() {
  const [abierta, setAbierta] = useState<boolean | null>(null);
  const ruta = usePathname();

  useEffect(() => {
    const abrir = () => setAbierta(true);
    window.addEventListener(PEDIDA, abrir);
    return () => window.removeEventListener(PEDIDA, abrir);
  }, []);

  // El marco no se va al cambiar de pantalla: con Atrás, la hoja se quedaba encima de la anterior.
  useEffect(() => () => setAbierta((antes) => (antes === null ? null : false)), [ruta]);

  return abierta === null ? null : <ChangeLocationSheet open={abierta} onClose={() => setAbierta(false)} />;
}

/** La salida para quien no da el permiso de ubicación: buscar su colonia o marcarla en el mapa. */
export function ElegirZona({ children = "Elegir mi zona" }: { children?: ReactNode }) {
  const { pedirSesion } = useMuroSesion();
  return (
    <Button
      type="button"
      variant="secondary"
      size="lg"
      aria-haspopup="dialog"
      onClick={() => { if (pedirSesion("Inicia sesión para elegir tu zona")) window.dispatchEvent(new Event(PEDIDA)); }}
    >
      {children}
    </Button>
  );
}
