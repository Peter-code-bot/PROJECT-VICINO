/**
 * Paginas con limite de cargas por IP en proxy.ts, y el prefijo de la clave de
 * cada una. Cada prefijo es un cubo propio, y proxy.ts le da su limitador.
 *
 * - `pagina`: el home y /buscar, las dos superficies mas caras del sitio,
 *   /comunidades, que se abre sin cuenta y manda al home, y
 *   /borrado-de-datos/<codigo>, publica y que lee la base (paginaRateLimit).
 * - `unirse`: la pagina de un enlace de invitacion, /comunidades/unirse/<token>.
 *   Es publica, y cada carga con un token de forma valida lee la base
 *   (unirseRateLimit: en un evento la abre una sala entera).
 *
 * Las demas paginas legales no van aqui: el pie de cada pagina y la pantalla de
 * entrar las piden por adelantado, y gastarian el cupo de toda una conexion.
 *
 * El proxy arma la clave como `<prefijo>:<ip>`: de la ruta solo sale el
 * prefijo, asi que el token no llega ni a la clave ni a un log.
 *
 * Modulo puro: lo importan proxy.ts y lib/comunidades/limite-invitacion.test.ts.
 */
import { sinEscapesDeMas } from "@/lib/navigation/direccion-normal";

export type PrefijoDeLimite = "pagina" | "unirse";

/**
 * La invitacion como la ve el proxy (request.nextUrl.pathname): un tramo tras
 * /comunidades/unirse/, con o sin el sufijo con que el matcher compilado deja
 * pasar la navegacion RSC y los prefetch por segmento (`.rsc`, y
 * `.segments/...` sin el `.rsc` final, que Next quita antes de llamar al
 * proxy). Acepta barras repetidas, una barra final y cualquier mayuscula:
 * contar una ruta de mas solo gasta cupo de la misma IP.
 *
 * /comunidades/unirse/<token>/qr no cuenta aqui: esa ruta tiene su propio
 * limite. Lineal: el tramo no cruza barras, y `.*` solo corre tras
 * `.segments/`, al final.
 */
const PAGINA_DE_INVITACION = /^\/+comunidades\/+unirse\/+[^/]+?(?:\.rsc|\.segments\/.*)?\/*$/i;
/** La de una solicitud de borrado, con las mismas formas. */
const PAGINA_DE_BORRADO = /^\/+borrado-de-datos\/+[^/]+?(?:\.rsc|\.segments\/.*)?\/*$/i;

/** El prefijo del cubo de `ruta`, o null si esa ruta no tiene limite de pagina. */
export function paginaConLimite(ruta: string): PrefijoDeLimite | null {
  const limpia = sinEscapesDeMas(ruta);
  if (limpia === "/" || limpia === "/buscar" || limpia === "/comunidades" || PAGINA_DE_BORRADO.test(limpia)) return "pagina";
  if (PAGINA_DE_INVITACION.test(limpia)) return "unirse";
  return null;
}
