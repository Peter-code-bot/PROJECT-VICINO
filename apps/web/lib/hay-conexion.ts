const TOPE_MS = 8_000;

/**
 * Si VICINO contesta, sea lo que sea. Con HEAD: el service worker solo atiende GET, y uno guardado
 * diria que hay red sin haberla. El archivo es de los que no pasan por el proxy.
 */
export async function hayConexion(): Promise<boolean> {
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), TOPE_MS);
  try {
    await fetch("/manifest.json", { method: "HEAD", cache: "no-store", signal: corte.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(reloj);
  }
}
