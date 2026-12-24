/** Lo que se pide con una señal que se corta con la primera que se corte de varias. */
export interface SenalesJuntas {
  signal: AbortSignal;
  /**
   * Quita lo que se colgó en cada una, sin cortar nada. Va al terminar lo pedido: en la que dure más
   * (la de un video entero) se quedaba un aviso por petición.
   */
  soltar: () => void;
}

/** Lo que hace AbortSignal.any, que no existe antes de iOS 17.4. */
export function juntarSenales(senales: readonly (AbortSignal | null | undefined)[]): SenalesJuntas {
  const junta = new AbortController();
  const fin = new AbortController();
  for (const senal of senales) {
    const cortar = () => {
      fin.abort();
      junta.abort(senal?.reason);
    };
    if (senal?.aborted) cortar();
    else senal?.addEventListener("abort", cortar, { signal: fin.signal });
  }
  return { signal: junta.signal, soltar: () => fin.abort() };
}
