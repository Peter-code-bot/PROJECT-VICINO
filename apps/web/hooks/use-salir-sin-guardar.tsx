"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { AL_REGRESAR } from "@/lib/navigation/al-regresar";

/** A dónde iba, si a la pantalla anterior o a un enlace. */
type Salida = { atras: true } | { ruta: string };

/** La ruta de VICINO a la que lleva este toque, o null si no saca de la pantalla. */
function rutaDelToque(evento: MouseEvent): string | null {
  if (evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return null;
  const enlace = evento.target instanceof Element ? evento.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!enlace || enlace.hasAttribute("download") || (enlace.target && enlace.target !== "_self")) return null;
  const { origin, pathname, search, hash } = new URL(enlace.href, window.location.href);
  const { location } = window;
  if (origin !== location.origin || pathname + search === location.pathname + location.search) return null;
  return pathname + search + hash;
}

/**
 * Pregunta antes de salir de una pantalla con algo sin guardar. Devuelve la pregunta, que
 * hay que pintar. `hayCambios` se consulta al momento de salir: si no cambió nada, no
 * pregunta. Cubre los enlaces de la pantalla y de las barras, el «atrás» de Android y
 * cerrar o recargar la pestaña; el «atrás» del navegador no se puede detener.
 */
export function useSalirSinGuardar(hayCambios: () => boolean, descripcion: string) {
  const router = useRouter();
  const [salida, setSalida] = useState<Salida | null>(null);
  const cambios = useRef(hayCambios);
  const foco = useRef<Element | null>(null);

  useEffect(() => {
    cambios.current = hayCambios;
  });

  useEffect(() => {
    const preguntar = (evento: Event, a: Salida) => {
      evento.preventDefault();
      evento.stopPropagation();
      foco.current = document.activeElement;
      setSalida(a);
    };
    const alTocar = (evento: MouseEvent) => {
      const ruta = rutaDelToque(evento);
      if (ruta !== null && cambios.current()) preguntar(evento, { ruta });
    };
    const alRegresar = (evento: Event) => {
      if (cambios.current()) preguntar(evento, { atras: true });
    };
    const alCerrar = (evento: BeforeUnloadEvent) => {
      if (!cambios.current()) return;
      evento.preventDefault();
      // Los navegadores de antes solo preguntan si se pone esto.
      evento.returnValue = "";
    };
    // En la captura de window: antes de que el enlace de Next reciba el toque.
    window.addEventListener("click", alTocar, true);
    window.addEventListener(AL_REGRESAR, alRegresar);
    window.addEventListener("beforeunload", alCerrar);
    return () => {
      window.removeEventListener("click", alTocar, true);
      window.removeEventListener(AL_REGRESAR, alRegresar);
      window.removeEventListener("beforeunload", alCerrar);
    };
  }, []);

  function salir() {
    setSalida(null);
    if (!salida) return;
    if ("ruta" in salida) router.push(salida.ruta);
    else window.history.back();
  }

  return (
    <ConfirmacionCuenta
      open={salida !== null}
      onClose={() => setSalida(null)}
      titulo="¿Salir sin guardar?"
      descripcion={descripcion}
      cancelar="Seguir editando"
      confirmar="Salir sin guardar"
      botones="lg"
      pendiente={false}
      onConfirmar={salir}
      restaurarFoco={() => {
        if (foco.current instanceof HTMLElement) foco.current.focus();
      }}
    />
  );
}
