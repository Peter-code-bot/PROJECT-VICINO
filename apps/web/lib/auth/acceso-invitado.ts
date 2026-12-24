import { destinoAutenticadoSeguro } from "./destino-seguro";
import { esRutaLegal } from "../navigation/rutas-legales";

const PUBLICAS = ["/login", "/register", "/forgot-password", "/reset-password", "/centro-de-ayuda", "/cuenta-eliminada", "/comunidades/unirse"];
const TECNICAS = ["/auth", "/callback", "/.well-known", "/api", "/_next"];
const RUTA_EVENTO_PUBLICABLE_RE =
  /^\/comunidades\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/eventos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/calendario)?$/i;
/**
 * El dibujo del QR de una publicacion (/[categoria]/[slug]/qr). La app lo abre en el navegador del telefono, que no
 * tiene la sesion. Solo esa forma: la ficha la sigue pidiendo, y la ruta no lee nada de la publicacion.
 */
const RUTA_QR_DE_FICHA_RE = /^\/[a-z0-9-]+\/[a-z0-9-]+\/qr$/i;

/** Shared by navigation and proxy. Auth callbacks and public Home reads stay reachable. */
export function requiereSesion(ruta: string): boolean {
  try {
    const url = new URL(ruta, "https://vicino.invalid");
    if (url.origin !== "https://vicino.invalid") return false;
    const path = decodeURIComponent(url.pathname).replace(/\/$/, "") || "/";
    if (path === "/") {
      const feeds = url.searchParams.getAll("feed");
      const tabs = url.searchParams.getAll("tab");
      // Solicitudes y comunidades tienen previews nacionales propios. Los
      // filtros, Siguiendo, Mis comunidades y pedir algo siguen siendo de la cuenta.
      return url.searchParams.getAll("cats").some(Boolean) || url.searchParams.has("pedir") || feeds.length > 1 || tabs.length > 1 ||
        feeds.some(feed => !["", "parati", "solicitudes", "comunidades"].includes(feed)) ||
        tabs.some(tab => !["", "muro", "descubrir"].includes(tab));
    }
    if (esRutaLegal(path)) return false;
    // Solo esa direccion: manda a la vista previa publica del inicio. Lo que cuelga de ella pide sesion.
    if (path === "/comunidades") return false;
    if (RUTA_EVENTO_PUBLICABLE_RE.test(path)) return false;
    // Sin decodificar: /ropa/x%2Fqr es la ficha de «x/qr», no un QR.
    if (RUTA_QR_DE_FICHA_RE.test(url.pathname)) return false;
    return ![...PUBLICAS, ...TECNICAS].some(base => path === base || path.startsWith(`${base}/`));
  } catch { return true; }
}

export function loginPara(destino: string): string {
  return `/login?next=${encodeURIComponent(destinoAutenticadoSeguro(destino))}`;
}

export const COOKIE_DESTINO_ONBOARDING = "vicino_onboarding_next";
