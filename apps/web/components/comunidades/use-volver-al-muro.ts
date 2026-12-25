import { useEffect, useRef } from "react";
import { currentCommunityEntryId } from "@/lib/navigation/retorno-comunidad";

/** Donde se quedo leyendo quien salio del muro. Solo el ultimo, y se va al cerrar la pagina. */
let dejado: { entrada: string; y: number } | null = null;

/** Paginas que se vuelven a cargar como mucho para llegar a ese sitio. */
const MAX_PAGINAS = 6;

/**
 * Al regresar con «atrás», el muro vuelve a abrir solo con su primera pagina y el
 * navegador no puede bajar hasta donde se estaba leyendo. Aqui se baja al final,
 * que es lo que carga la pagina siguiente, hasta que ese sitio existe. Si la
 * persona toca la pantalla, se queda donde esta.
 */
export function useVolverAlMuro(activo: boolean, cuantas: number, hayMas: boolean): void {
  const destino = useRef<number | null>(null);
  const paginas = useRef(0);

  useEffect(() => {
    if (!activo) return;
    if (dejado && dejado.entrada === currentCommunityEntryId()) destino.current = dejado.y;
    const guardar = () => {
      if (destino.current !== null) return;
      const entrada = currentCommunityEntryId();
      if (entrada) dejado = { entrada, y: window.scrollY };
    };
    const soltar = () => {
      destino.current = null;
    };
    const gestos = ["touchstart", "wheel", "keydown", "mousedown"] as const;
    window.addEventListener("scroll", guardar, { passive: true });
    gestos.forEach((gesto) => window.addEventListener(gesto, soltar, { passive: true }));
    return () => {
      window.removeEventListener("scroll", guardar);
      gestos.forEach((gesto) => window.removeEventListener(gesto, soltar));
    };
  }, [activo]);

  useEffect(() => {
    if (destino.current === null) return;
    const fondo = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo({ top: Math.min(destino.current, fondo), behavior: "instant" });
    paginas.current += 1;
    if (destino.current <= fondo || !hayMas || paginas.current >= MAX_PAGINAS) destino.current = null;
  }, [cuantas, hayMas]);
}
