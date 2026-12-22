/**
 * Los enlaces que abren la app o que llegan con ella abierta.
 *
 * Capacitor guarda el que llega sin nadie escuchando (la app cerrada, o su pagina
 * recargando) y se lo da SOLO al primero que escucha. Con cada componente
 * escuchando por su lado le tocaba al de los avisos, que solo mira el token de
 * push: el enlace se perdia y la app se quedaba en la portada. Por eso escucha
 * este modulo, una vez por pagina, y reparte.
 *
 * Tiene que escuchar antes que los avisos, y eso lo da el orden del layout raiz:
 * CapacitorInit va antes que PushNotificationInit y se suscribe sin esperar a
 * nada. Lo vigila enlaces-nativos.test.ts con el layout real.
 */
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { FCM_TOKEN_DEEP_LINK_PREFIX } from "@/lib/auth/deep-link-constants";

export interface EnlaceNativo {
  url: string;
  /**
   * false: lo acaban de tocar. true: solo lo dice getLaunchUrl(), que repite el
   * mismo despues de cada recarga.
   */
  deArranque: boolean;
}

type Oyente = (enlace: EnlaceNativo) => void;

let oyentes: readonly Oyente[] = [];
let escuchando = false;
let arranqueLeido = false;
/** El ultimo que llego antes de saber con cual arranco la app. */
let enEspera: string | undefined;

/** El nombre es de cuando solo lo usaba Auth: cambiarlo repetiria enlaces en las apps abiertas al publicar. */
const claveDeAtendido = (url: string) => `vicino:auth-regreso:${url}`;

/**
 * Si este enlace ya se abrio. Se recuerda mientras viva el WebView; un arranque
 * en frio trae sessionStorage vacio.
 */
function yaAtendido(url: string): boolean {
  try {
    return sessionStorage.getItem(claveDeAtendido(url)) !== null;
  } catch {
    return false;
  }
}

/** Lo llama quien abre un enlace, para que getLaunchUrl() no lo repita al recargar. */
export function anotarAtendido(url: string): void {
  try {
    sessionStorage.setItem(claveDeAtendido(url), "1");
  } catch { /* WebView sin almacenamiento: solo cubre esta carga. */ }
}

/** El token de push de iPhone viaja por el mismo canal; lo recoge usePushNotifications. */
const esEnlace = (url: string | undefined): url is string =>
  url !== undefined && !url.startsWith(FCM_TOKEN_DEEP_LINK_PREFIX);

function repartir(enlace: EnlaceNativo): void {
  for (const oyente of oyentes) oyente(enlace);
}

async function escuchar(): Promise<void> {
  void App.addListener("appUrlOpen", ({ url }) => {
    if (!esEnlace(url)) return;
    if (arranqueLeido) repartir({ url, deArranque: false });
    else enEspera = url;
  });
  // El puente contesta en orden: con esta respuesta ya llegaron los guardados.
  const arranque = await App.getLaunchUrl().then((respuesta) => respuesta?.url, () => undefined);
  arranqueLeido = true;

  if (enEspera !== undefined) {
    // Al recrear la app, Android entrega el enlace que la creo y detras el que
    // tocaron. El viejo ya tuvo su turno: que no vuelva en la recarga siguiente.
    if (esEnlace(arranque) && arranque !== enEspera) anotarAtendido(arranque);
    repartir({ url: enEspera, deArranque: false });
  } else if (esEnlace(arranque) && !yaAtendido(arranque)) {
    repartir({ url: arranque, deArranque: true });
  }
}

/**
 * Entrega cada enlace a todos los oyentes; cada uno filtra los suyos. En web no
 * hace nada. Devuelve como dejar de escuchar.
 */
export function escucharEnlaces(oyente: Oyente): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};
  oyentes = [...oyentes, oyente];
  if (!escuchando) {
    escuchando = true;
    void escuchar();
  }
  return () => {
    oyentes = oyentes.filter((otro) => otro !== oyente);
  };
}
