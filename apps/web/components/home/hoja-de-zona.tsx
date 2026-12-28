"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMuroSesion } from "@/components/auth/muro-sesion";
import { bajarPestana } from "./pestana-diferida";

const bajarHoja = bajarPestana(() => import("./change-location-sheet").then((m) => m.ChangeLocationSheet), { action: "ubicacion" });
const ChangeLocationSheet = dynamic(bajarHoja, { ssr: false });

const PEDIDA = "vicino:elegir-zona";

/**
 * La hoja para elegir zona, abierta desde cualquier pantalla con <ElegirZona />. Va en el marco
 * de la app y no junto al botón: al elegir, la zona se aplica en el acto y la pantalla que la
 * pidió («Activa tu ubicación») desaparece; si la hoja fuera suya, se cerraría antes de ajustar la distancia.
 */
export function HojaDeZona() {
  const [abierta, setAbierta] = useState<boolean | null>(null);
  const ruta = usePathname();
  const toque = useRef(0);

  useEffect(() => {
    // Se pinta ya bajada: va en el marco de la app, y ahí un fallo no tiene dónde decirse.
    const abrir = async () => {
      const este = ++toque.current;
      await bajarHoja();
      if (este !== toque.current) return;
      if (bajarHoja.yaLlego()) setAbierta(true);
      else toast.error("No se pudo abrir. Revisa tu conexión e inténtalo de nuevo.");
    };
    window.addEventListener(PEDIDA, abrir);
    return () => window.removeEventListener(PEDIDA, abrir);
  }, []);

  // El marco no se va al cambiar de pantalla: con Atrás, la hoja se quedaba encima de la anterior.
  useEffect(() => () => {
    toque.current += 1;
    setAbierta((antes) => (antes === null ? null : false));
  }, [ruta]);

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
