/**
 * Los errores de Meta en una sola lista: qué quiere decir cada número. De aquí sale si se vuelve a
 * intentar, si se tira la llave de una tienda, si se avisa al equipo y qué lee la persona. Nadie más
 * escribe un número de Meta: quien lo necesite, pregunta aquí (lo vigila clasificar.test.ts). En
 * corto está en docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md.
 *
 * De la documentación de Meta, leída el 27-dic-2026: documentation/business-messaging/whatsapp/
 * support/error-codes y throughput, docs/messenger-platform/error-codes y europe-japan-updates,
 * docs/graph-api/guides/error-handling, docs/graph-api/overview/rate-limiting y docs/graph-api/reference/page.
 *
 * No están los números propios, que son negativos (lib/whatsapp/presentacion.ts); ni lo que Instagram
 * puede decir solo con palabras (codigoPorElTexto, en presentacion.ts); ni los de la ventana con que se
 * conecta un WhatsApp, que se leen ahí y no llegan al servidor (pagina-de-whatsapp.ts).
 *
 * Lo importan componentes de cliente: aquí no va nada de servidor.
 */

/** `otro`: no está en la lista. Nunca tira una llave ni le pide a la tienda que vuelva a conectar. */
export type MotivoDeMeta =
  | "temporal" | "llave" | "permiso" | "ventana"
  | "persona" | "su_pais" | "sin_whatsapp" | "sin_su_numero" | "su_propio_numero" | "fuera_de_la_prueba"
  | "ritmo" | "muy_seguido" | "calidad" | "sancion" | "cobro"
  | "sin_cuenta" | "sin_nombre" | "sin_vincular"
  | "otra_app" | "dato" | "regreso" | "otro";

interface Numeros {
  codigos?: readonly number[];
  /** Separan causas que Meta junta en un mismo código, como 10 y 100. */
  subcodigos?: readonly number[];
}

/**
 * De los números de Meta, el único que tira la llave de una tienda, y solo si lo repite (lib/whatsapp/graph.ts).
 * Sin él también se tira: si su Instagram resulta personal, o si le quitan el permiso a VICINO en Meta o en WhatsApp.
 */
const LLAVE_RECHAZADA = 190;

/** También es el que se pone cuando Meta no da el token de una página y no dice por qué. */
export const SIN_PERMISO = 10;

/** El dueño de ese Instagram apagó el acceso a sus mensajes. */
const MENSAJES_APAGADOS = 2534041;

/** Con su subcódigo, Meta dice qué fue lo que no valió. */
const UN_DATO = 100;

/**
 * Meta no encuentra lo que se le pide, o no deja verlo: al contestar, la cuenta de la tienda. Como subcódigo solo
 * dice eso junto al 100, porque con el 1 los del 1 al 99 son otra cosa. En WhatsApp también llega como código, y es
 * que ese número ya no existe.
 */
const NO_LO_ENCUENTRA = 33;

export const ERRORES_DE_META: Readonly<Record<Exclude<MotivoDeMeta, "otro">, Numeros>> = {
  // Pasajero: Meta falló por dentro y no dice la causa. Se vuelve a intentar.
  temporal: { codigos: [1, 2, 1200, 131000, 131016, 133004] },

  // La llave venció o ya no vale. El 0 y el 102 dicen lo mismo y no la tiran: el 0, Meta solo lo publica para
  // WhatsApp; el 102 puede ser otra cosa, según su subcódigo.
  llave: { codigos: [0, 102, LLAVE_RECHAZADA] },

  // Falta un permiso, o lo quitaron. También los de 200 a 299 que no tienen su propio renglón.
  permiso: { codigos: [3, SIN_PERMISO, 131005], subcodigos: [2018028, MENSAJES_APAGADOS] },

  // Pasaron las 24 horas para contestar.
  ventana: { codigos: [131047], subcodigos: [2018065, 2018278, 2534022] },

  // La persona o su número no está, o no se le puede escribir. 230 cae entre los de permiso, pero la
  // referencia de una página le da renglón propio: es de esa persona.
  persona: { codigos: [230, 551], subcodigos: [1545041, 2018001, 2018108, 2534014] },
  // No lo dejan las reglas de un país: las de WhatsApp para escribirle a alguien de ahí, o las de privacidad de Europa y Japón.
  su_pais: { codigos: [130497], subcodigos: [2018336] },
  sin_whatsapp: { codigos: [131026] },
  sin_su_numero: { codigos: [131062] },
  su_propio_numero: { codigos: [131021] },
  fuera_de_la_prueba: { codigos: [131030] },

  // Meta frenó: por ritmo (de la app, de una página, de Instagram, de Messenger o de una cuenta de
  // WhatsApp), por escribirle muy seguido a la misma persona, por calidad, por una sanción o por el cobro.
  // El 131057 es la cuenta en mantenimiento, por ejemplo mientras Meta le sube el ritmo. No va en `temporal`:
  // mientras dura no sale nada, así que no queda la duda de si el mensaje llegó.
  ritmo: { codigos: [4, 17, 32, 341, 613, 80001, 80002, 80006, 80007, 80008, 130429, 131057], subcodigos: [2534040] },
  muy_seguido: { codigos: [131056] },
  calidad: { codigos: [131048, 131049] },
  sancion: { codigos: [368, 131031], subcodigos: [1893063, 2534029] },
  cobro: { codigos: [131042] },

  // A la cuenta de la tienda le falta algo en Meta: no la encuentra, o su número no está registrado; el nombre
  // de ese número no está aprobado; o no se ve que su Instagram y su página estén vinculados.
  sin_cuenta: { codigos: [133010], subcodigos: [NO_LO_ENCUENTRA] },
  sin_nombre: { codigos: [131037] },
  sin_vincular: { subcodigos: [2534077] },

  // Otra herramienta conectada a la cuenta atiende esa conversación.
  otra_app: { subcodigos: [2018300, 2534037] },

  // Algo de lo que se mandó no vale. Al conectar es el código de la ventana de Meta, que ya se usó o
  // venció; con su subcódigo es la dirección de regreso, que es nuestra. Ese subcódigo no está publicado.
  dato: { codigos: [UN_DATO] },
  regreso: { subcodigos: [36008] },
};

const motivosPor = (cuales: keyof Numeros): ReadonlyMap<number, MotivoDeMeta> =>
  new Map(
    (Object.keys(ERRORES_DE_META) as Array<keyof typeof ERRORES_DE_META>).flatMap((motivo) =>
      (ERRORES_DE_META[motivo][cuales] ?? []).map((numero) => [numero, motivo] as const),
    ),
  );

const POR_CODIGO = motivosPor("codigos");
const POR_SUBCODIGO = motivosPor("subcodigos");

/** De los dos números de un error, el que dice la causa: el subcódigo, si está en la lista. Es el que se guarda. */
export function numeroQueExplica(codigo: number | null, subcodigo?: number | null): number | null {
  if (typeof subcodigo !== "number" || !POR_SUBCODIGO.has(subcodigo)) return codigo;
  return subcodigo === NO_LO_ENCUENTRA && codigo !== UN_DATO ? codigo : subcodigo;
}

/** Qué quiere decir el número de un error de Meta: el código, o el subcódigo que se guardó en su lugar. Null: no dio ninguno. */
export function motivoDeMeta(numero: number | null): MotivoDeMeta {
  if (numero === null) return "otro";
  const deUnPermiso = numero >= 200 && numero <= 299;
  return POR_CODIGO.get(numero) ?? POR_SUBCODIGO.get(numero) ?? (deUnPermiso ? "permiso" : "otro");
}

/** Meta dice que la llave de una tienda ya no vale. Recibe el código tal como llegó. */
export const laLlaveYaNoSirve = (codigo: unknown): boolean => codigo === LLAVE_RECHAZADA;

/** La tienda lo prende en la app de Instagram. Meta no siempre da este subcódigo: ver codigoPorElTexto. */
export const sonLosMensajesApagados = (subcodigo: number | null): boolean => subcodigo === MENSAJES_APAGADOS;

/** Con esa llave no saldría nada más, y no se arregla solo: venció, le falta un permiso, o su Instagram no se ve vinculado. */
export const esDeLaLlave = (numero: number | null): boolean => ["llave", "permiso", "sin_vincular"].includes(motivoDeMeta(numero));

/** Se pasa sin que nadie haga nada: Meta falló por dentro, o vamos muy rápido. */
export const sePasaSolo = (numero: number | null): boolean => ["temporal", "ritmo", "muy_seguido"].includes(motivoDeMeta(numero));
