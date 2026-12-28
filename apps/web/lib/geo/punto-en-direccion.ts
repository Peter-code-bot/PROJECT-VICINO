/**
 * Un punto en la dirección de una pantalla lleva tres decimales (unos 110 m), los mismos que la
 * cookie: la dirección se guarda en el historial y se comparte.
 */
interface Punto { lat: number; lng: number }

const aTres = (numero: number) => Number(numero.toFixed(3));

export function puntoDeDireccion({ lat, lng }: Punto): Punto {
  return { lat: aTres(lat), lng: aTres(lng) };
}

export function ponerPunto(params: URLSearchParams, punto: Punto): void {
  const { lat, lng } = puntoDeDireccion(punto);
  params.set("lat", String(lat));
  params.set("lng", String(lng));
}

/** La misma dirección con su punto redondeado, para un enlace que lo trae más fino; si no lo trae, null. */
export function direccionConPuntoRedondeado(ruta: string, params: Record<string, string | string[] | undefined>): string | null {
  const nueva = new URLSearchParams();
  let cambio = false;
  for (const [clave, valor] of Object.entries(params)) {
    for (const texto of [valor ?? []].flat()) {
      const numero = clave === "lat" || clave === "lng" ? Number(texto) : NaN;
      const fino = Number.isFinite(numero) && aTres(numero) !== numero;
      if (fino) cambio = true;
      nueva.append(clave, fino ? String(aTres(numero)) : texto);
    }
  }
  return cambio ? `${ruta}?${nueva}` : null;
}
