/**
 * «Mis redes» conecta una cuenta de Meta en su propio dominio,
 * conectar.vicinomarket.com, que no tiene la sesión de VICINO. Ahí solo existe lo
 * de RUTAS_DEL_VIAJE, y esas direcciones no existen en ningún otro dominio.
 *
 * Es la única lista: la usan proxy.ts, cada ruta del viaje y las pruebas. Una
 * dirección nueva del viaje se agrega aquí. El matcher de proxy.ts, que Next lee
 * sin ejecutar, repite los dos dominios: lo vigila dominio-del-viaje.test.ts.
 *
 * Módulo puro: proxy.ts lo carga en todas las páginas.
 */
export const RUTAS_DEL_VIAJE = [
  "/conectar/instagram",
  "/conectar/messenger",
  "/conectar/whatsapp",
  "/conectar/listo",
  // Los guiones de /conectar/[red], en public/. El segundo es solo de WhatsApp.
  "/conectar/viaje.js",
  "/conectar/whatsapp.js",
  "/api/redes/boleto",
  "/api/redes/vuelta",
  "/api/redes/whatsapp/codigo",
  "/api/redes/cancelar",
] as const;

const DEL_VIAJE: ReadonlySet<string> = new Set(RUTAS_DEL_VIAJE);

/** Los dominios del viaje empiezan igual y siguen con el del sitio. */
const PREFIJO = "conectar.";
const SITIO = "vicinomarket.com";
const LOCAL = "localhost";

/** Un dominio como lo compara el navegador: en minúsculas y sin el punto final. */
function partesDe(host: string | null): { dominio: string; puerto: string } {
  const [, dominio = "", puerto = ""] = /^(.*?)\.?(:\d+)?$/.exec((host ?? "").trim().toLowerCase()) ?? [];
  return { dominio, puerto };
}

/** Next encuentra la página también con letras codificadas (%63 es «c») o con barras de más. */
function comoLaLeeNext(ruta: string): string {
  try {
    return decodeURIComponent(ruta).replace(/^\/+/, "/");
  } catch {
    return ruta;
  }
}

/**
 * De quién es una dirección en el dominio donde se pidió: del `viaje`, de `vicino`
 * (sigue su camino de siempre) o `no_existe` y contesta 404. `host` es la cabecera
 * Host: en `next dev`, request.url dice localhost aunque se haya pedido otro.
 *
 * Con la bandera apagada, conectar. no sirve nada: tampoco el sitio.
 */
export function lugarDeLaPeticion({ host, ruta, activo }: { host: string | null; ruta: string; activo: boolean }): "viaje" | "no_existe" | "vicino" {
  const { dominio } = partesDe(host);
  if (dominio === PREFIJO + SITIO || dominio === PREFIJO + LOCAL) {
    return activo && DEL_VIAJE.has(ruta) ? "viaje" : "no_existe";
  }
  const leida = comoLaLeeNext(ruta);
  return leida === "/conectar" || leida.startsWith("/conectar/") || DEL_VIAJE.has(leida) ? "no_existe" : "vicino";
}

/** Dónde se conecta quien está en `host`. Null donde no se puede: en una vista previa no hay conectar. */
export function origenDelViaje(host: string | null): string | null {
  const { dominio, puerto } = partesDe(host);
  if (dominio === SITIO) return `https://${PREFIJO}${SITIO}`;
  return dominio === LOCAL ? `http://${PREFIJO}${LOCAL}${puerto}` : null;
}

/** El VICINO al que se regresa desde `host`. */
export function origenDeVicino(host: string | null): string | null {
  const { dominio, puerto } = partesDe(host);
  if (dominio === PREFIJO + SITIO) return `https://${SITIO}`;
  return dominio === PREFIJO + LOCAL ? `http://${LOCAL}${puerto}` : null;
}

/** El dominio de una cookie que reciben los dos sitios. Undefined si no se puede: localhost y conectar.localhost no comparten. */
export function dominioDeLosDos(host: string | null): string | undefined {
  return partesDe(host).dominio === SITIO ? SITIO : undefined;
}

const ESCRIBE: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function hostDelOrigen(origen: string | null): string | null {
  // «null» es lo que manda una página que no dice de dónde viene.
  if (!origen || origen === "null") return null;
  try {
    return new URL(origen).host;
  } catch {
    return null;
  }
}

/**
 * Una escritura que viene de otro subdominio: Sec-Fetch-Site dice «same-site», o
 * Origin es un subdominio de VICINO que no es el que se pidió. Hacen falta las dos
 * porque Safari no manda Sec-Fetch-Site hasta la 16.4.
 *
 * Sin ninguna de las dos no hay nada que comparar y pasa: así llaman los servidores
 * (los avisos de Meta, la base, Apple Wallet).
 */
export function escribeDesdeOtroSubdominio(
  { metodo, host, origen, sitio }: { metodo: string; host: string | null; origen: string | null; sitio: string | null },
): boolean {
  if (!ESCRIBE.has(metodo)) return false;
  if (sitio === "same-site") return true;
  const suyo = hostDelOrigen(origen);
  if (suyo === null || suyo === host?.trim().toLowerCase()) return false;
  const { dominio } = partesDe(suyo);
  return dominio.endsWith(`.${SITIO}`) || dominio.endsWith(`.${LOCAL}`);
}

/**
 * Una escritura que sale de una página del mismo dominio que la recibe. Aquí, al
 * revés que arriba, lo que no dice de dónde viene no pasa: a las rutas del viaje
 * solo las llama un navegador.
 */
export function vieneDeSuPagina(cabeceras: Headers): boolean {
  const sitio = cabeceras.get("sec-fetch-site");
  if (sitio) return sitio === "same-origin";
  const suyo = hostDelOrigen(cabeceras.get("origin"));
  return suyo !== null && suyo === cabeceras.get("host")?.trim().toLowerCase();
}
