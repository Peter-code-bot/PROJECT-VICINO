// Reintentos de send-push: un fallo pasajero del servicio de avisos se vuelve a pedir, con un tope
// de tiempo. Sin imports remotos: corre en Deno (la función) y en node:test (reintentos.test.ts).

/** Lo que se espera antes de cada reintento: son dos. */
const ESPERAS_MS = [500, 1_000];
/** Lo más que se espera una respuesta. */
const PLAZO_MS = 3_000;
/** Con menos tiempo que esto no vale la pena volver a pedir. */
const MINIMO_MS = 1_000;
/** Demasiadas peticiones, un tropiezo del servicio, o una pasarela a la que no le contestó. */
const PASAJEROS = [429, 500, 502, 503, 504];

const RELOJ = {
  ahora: () => performance.now(),
  esperar: (ms: number) => new Promise<void>((listo) => setTimeout(listo, ms)),
  plazo: (ms: number) => AbortSignal.timeout(Math.max(1, Math.floor(ms))),
};

/**
 * Pide y, si el fallo es pasajero (sin respuesta, o uno de PASAJEROS), vuelve a pedir hasta dos
 * veces mientras quepa antes de `limite` (la hora del reloj). Lo demás se devuelve tal cual, y el
 * último fallo también: quien llama lo ve igual que si no se hubiera reintentado.
 */
export async function conReintentos(
  pedir: (senal: AbortSignal) => Promise<Response>,
  limite: number,
  reloj = RELOJ,
): Promise<Response> {
  for (let intento = 0; ; intento++) {
    let respuesta: Response | undefined;
    let error: unknown;
    try {
      // El primer intento se hace siempre y con su plazo entero.
      const plazo = intento === 0 ? PLAZO_MS : Math.min(PLAZO_MS, limite - reloj.ahora());
      respuesta = await pedir(reloj.plazo(plazo));
      if (!PASAJEROS.includes(respuesta.status)) return respuesta;
    } catch (sinRespuesta) {
      error = sinRespuesta;
    }

    // Si el servicio dice cuántos segundos esperar, no se le pide antes.
    const pedida = Number(respuesta?.headers.get("retry-after")) || 0;
    const espera = Math.max(ESPERAS_MS[intento] ?? Infinity, pedida * 1_000);
    if (reloj.ahora() + espera + MINIMO_MS > limite) {
      if (respuesta) return respuesta;
      throw error;
    }
    console.warn("send-push: fallo pasajero, se reintenta", respuesta?.status ?? "sin respuesta");
    respuesta?.body?.cancel().catch(() => {});
    await reloj.esperar(espera);
  }
}
