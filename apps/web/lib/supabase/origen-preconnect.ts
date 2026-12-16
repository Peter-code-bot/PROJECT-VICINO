/**
 * Origen de Supabase para el `<link rel="preconnect">` del layout raiz.
 *
 * Sale de NEXT_PUBLIC_SUPABASE_URL (el mismo proyecto al que apunta el
 * cliente en cada entorno), para que una Preview contra staging no abra una
 * conexion con otro proyecto. Devuelve solo el origen (sin ruta, query ni
 * credenciales). Si la variable falta o no es una URL http(s) valida,
 * devuelve null y el layout no pinta el link: nunca lanza.
 */
export function origenSupabasePreconnect(
  valor: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  if (!valor) return null;
  try {
    const url = new URL(valor.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}
