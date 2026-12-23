"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ElegirZona } from "@/components/home/hoja-de-zona";
import { useGeolocation } from "@/hooks/useGeolocation";

/** `para`: lo que se podra ver con la ubicacion; completa «Para …, necesitamos saber dónde estás». */
export function ActivateLocationCard({ para = "ver el ranking de los mejores vendedores cerca de ti" }: { para?: string }) {
  const router = useRouter();
  const { state, request } = useGeolocation();
  // Solo el toque de esta tarjeta vuelve a pintar la ruta. useGeolocation
  // tambien pasa a `success` por su cuenta (al montar, si ya habia zona, y con
  // cada etiqueta nueva): un efecto que reaccionara a cualquier `success`
  // refrescaria sin que nadie lo pidiera.
  const pidioUbicacion = useRef(false);
  // Guardar una zona NUEVA se avisa con `vicino_location_updated`, y con ese
  // aviso SessionDataProvider, que envuelve todo el marketplace, ya refresca
  // la ruta. Si la tarjeta refrescara tambien, /rankings se pediria dos veces.
  const zonaAvisada = useRef(false);

  useEffect(() => {
    const avisar = () => {
      zonaAvisada.current = true;
    };
    window.addEventListener("vicino_location_updated", avisar);
    return () => window.removeEventListener("vicino_location_updated", avisar);
  }, []);

  useEffect(() => {
    if (!pidioUbicacion.current) return;
    if (state.status === "error") {
      pidioUbicacion.current = false;
      return;
    }
    if (state.status !== "success") return;
    pidioUbicacion.current = false;
    // La zona ya esta en la cookie (useGeolocation la guarda y la confirma
    // antes de dar `success`) y /rankings la lee de ahi en el servidor: basta
    // con volver a pintar la ruta. Antes se navegaba a /rankings?lat=…&lng=…,
    // y la zona quedaba en el historial, en los registros y en cualquier
    // enlace compartido. Sin aviso (la cookie ya valia lo mismo, por ejemplo
    // desde otra pestaña) nadie mas refresca: lo hace la tarjeta.
    if (!zonaAvisada.current) router.refresh();
  }, [state, router]);

  const activar = () => {
    pidioUbicacion.current = true;
    zonaAvisada.current = false;
    request();
  };

  const isLoading = state.status === "loading";
  const errorMessage = state.status === "error" ? state.message : null;

  return (
    <section className="mx-4 mt-8 rounded-xl border border-border bg-card p-6 text-center">
      <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-brand-texto">
        <MapPin className="h-6 w-6" aria-hidden />
      </div>
      <h2 className="mt-4 font-display text-xl font-semibold text-foreground">
        Activa tu ubicación
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {/* Decia «No guardamos tus coordenadas», y si se guardan: en la cookie
            de zona y en el almacenamiento del navegador. Tampoco promete «zona
            aproximada, no tu ubicación exacta»: ese almacenamiento guarda mas
            precision que la cookie (lib/geo/location-storage.ts). */}
        Para {para}, necesitamos saber dónde estás.{" "}
        Guardamos tu ubicación en este dispositivo para
        mostrarte lo que tienes cerca. Puedes cambiarla cuando quieras.
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <Button
          type="button"
          onClick={activar}
          loading={isLoading}
          variant="primary"
          size="lg"
        >
          {isLoading ? "Detectando…" : "Activar ubicación"}
        </Button>
        <ElegirZona />
      </div>
      {errorMessage ? (
        <p className="mt-3 text-xs text-destructive">{errorMessage}</p>
      ) : null}
    </section>
  );
}
