/** Para el `ref` de un aviso que puede salir fuera de la pantalla: React la llama una vez, cuando aparece. */
export function traerALaVista(aviso: HTMLElement | null): void {
  aviso?.scrollIntoView({ block: "nearest" });
}
