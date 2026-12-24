/** El navegador que otra app trae dentro. Ahí Google contesta «403 disallowed_useragent». */
export interface OtraApp {
  /** null si no dice de qué app es. */
  nombre: string | null;
  sistema: "android" | "iphone";
}

/** Lo que cada app agrega a su user agent. Messenger va antes que Facebook porque también trae «FBAV/». */
const MARCAS: ReadonlyArray<readonly [nombre: string, marca: RegExp]> = [
  ["Instagram", /Instagram/],
  ["Messenger", /FBAN\/Messenger|FB_IAB\/MESSENGER/],
  ["Facebook", /FBAN\/|FBAV\/|FB_IAB\/|MetaIAB Facebook/],
  ["TikTok", /musical_ly|trill_|AppName\/ultralite/],
  ["Threads", /Barcelona \d/],
  ["X", /Twitter/],
  ["LinkedIn", /LinkedInApp/],
  ["Snapchat", /Snapchat/],
  ["Pinterest", /Pinterest\//],
];

/**
 * En qué app está abierta la página, o null si es un navegador de verdad.
 *
 * No distingue la app de VICINO, que en Android también trae «; wv)»: eso se pregunta antes de llamarla.
 */
export function navegadorDeOtraApp(userAgent: string): OtraApp | null {
  const sistema = /Android/.test(userAgent) ? "android" : /iPhone|iPad|iPod/.test(userAgent) ? "iphone" : null;
  // La app de Google no cuenta, aunque en Android también traiga «; wv)».
  if (!sistema || /GSA\//.test(userAgent)) return null;

  const nombre = MARCAS.find(([, marca]) => marca.test(userAgent))?.[0] ?? null;
  // En iPhone hace falta la marca: una página guardada en el inicio se ve igual, y ahí Google sí funciona.
  const internoDeAndroid = sistema === "android" && userAgent.includes("; wv)");
  return nombre || internoDeAndroid ? { nombre, sistema } : null;
}
