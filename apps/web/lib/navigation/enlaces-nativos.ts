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
import { codigoYaUsado } from "@/lib/auth/codigos-usados";
import { esRegresoDeAuth, FCM_TOKEN_DEEP_LINK_PREFIX } from "@/lib/auth/deep-link-constants";
import { sinComprobante } from "@/lib/redes/comprobante";

export interface EnlaceNativo {
  url: string;
  /**
   * false: acaba de llegar, porque lo tocaron o porque Android recreo la app con
   * el. true: solo lo dice getLaunchUrl(), que repite el mismo tras cada recarga.
   */
  deArranque: boolean;
}

type Oyente = (enlace: EnlaceNativo) => void;

let oyentes: readonly Oyente[] = [];
let escuchando = false;
let arranqueLeido = false;
/** Los que llegaron antes de saber con cual arranco la app, en orden. */
let enEspera: readonly string[] = [];

/**
 * Los dos nombres que usaba la web de antes, el de Auth y el de los enlaces a una
 * pagina: sin ellos, al publicar esto cada app abierta repetiria su enlace. El
 * comprobante de una conexion no se guarda.
 */
const claveDeAtendido = (url: string) => `vicino:auth-regreso:${sinComprobante(url)}`;
const PAGINA_DE_ARRANQUE_DE_ANTES = "vicino:launch-url-consumida";

/**
 * Si este enlace ya se abrio. Se recuerda mientras viva el WebView; un arranque
 * en frio trae sessionStorage vacio.
 */
function yaAtendido(url: string): boolean {
  try {
    return sessionStorage.getItem(claveDeAtendido(url)) !== null
      || sessionStorage.getItem(PAGINA_DE_ARRANQUE_DE_ANTES) === url;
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

/** Lo que trae un regreso de Auth. De un enlace a una pagina, nada. */
function deAuth(url: string, parametro: "code" | "error"): string | null {
  if (!esRegresoDeAuth(url)) return null;
  try {
    return new URL(url).searchParams.get(parametro);
  } catch {
    return null;
  }
}

/**
 * De los que esperaban, el que se abre: el ultimo que tocaron. Salvo que sea un
 * error de Auth y antes llegara un codigo sin canjear: ahi vale el codigo, que no
 * vuelve por tocar otra vez. Es lo que traen dos toques al mismo correo (el segundo
 * avisa de que ese enlace ya se uso). El error no dice de que correo es.
 */
function elegir(enlaces: readonly string[]): string | undefined {
  const ultimo = enlaces.at(-1);
  if (ultimo === undefined || deAuth(ultimo, "error") === null) return ultimo;
  const conCodigoNuevo = enlaces.filter((url) => {
    const code = deAuth(url, "code");
    return code !== null && !codigoYaUsado(code);
  });
  return conCodigoNuevo.at(-1) ?? ultimo;
}

function repartir(enlace: EnlaceNativo): void {
  for (const oyente of oyentes) oyente(enlace);
}

async function escuchar(): Promise<void> {
  void App.addListener("appUrlOpen", ({ url }) => {
    if (!esEnlace(url)) return;
    if (arranqueLeido) repartir({ url, deArranque: false });
    else enEspera = [...enEspera, url];
  });
  // El puente contesta en orden: con esta respuesta ya llegaron los guardados.
  const arranque = await App.getLaunchUrl().then((respuesta) => respuesta?.url, () => undefined);
  arranqueLeido = true;

  // El de arranque va delante: en Android es el que creo la app, y el que tocaron
  // llega detras.
  const pendientes = esEnlace(arranque) && !yaAtendido(arranque) ? [arranque, ...enEspera] : enEspera;
  const elegido = elegir(pendientes);
  if (elegido === undefined) return;
  // Los demas ya tuvieron su turno: que ninguno vuelva en la recarga siguiente.
  for (const otro of pendientes) if (otro !== elegido) anotarAtendido(otro);
  repartir({ url: elegido, deArranque: !enEspera.includes(elegido) });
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
