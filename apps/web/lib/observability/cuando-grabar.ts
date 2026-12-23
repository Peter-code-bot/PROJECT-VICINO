/** Chrome dice cuanta memoria hay; Safari y Firefox no, y ahi cuenta como suficiente. */
export function telefonoModesto(navegador: object): boolean {
  const { deviceMemory = 8 } = navegador as { deviceMemory?: number };
  return deviceMemory <= 4;
}

/** Tres segundos despues de cargar, y desde ahi en cuanto el navegador no este haciendo nada. */
export function alQuedarLibre(tarea: () => void): void {
  const pedirTurno = () => setTimeout(() => (window.requestIdleCallback ?? setTimeout)(tarea), 3_000);
  if (document.readyState === "complete") pedirTurno();
  else window.addEventListener("load", pedirTurno, { once: true });
}
