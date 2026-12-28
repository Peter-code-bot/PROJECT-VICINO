/**
 * Un Meta de mentira para «Mis redes». Contesta según la dirección, no en orden, y apunta
 * cada petición. Es estricto en lo que rompería una conexión de verdad: un código vale una
 * vez y con la misma dirección de regreso, y la llave de una tienda va en la cabecera y con
 * su prueba. Las formas de cada respuesta salen de developers.facebook.com, leído el
 * 23-dic-2026 (y las de WhatsApp, el 24); lo que esa documentación no dice está anotado
 * donde se finge.
 *
 * Las llaves se hacen al correr y se reconocen por cómo empiezan.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";

export interface PeticionAMeta {
  metodo: string;
  url: URL;
  bearer: string | null;
  cuerpo: string | null;
  /** Next guarda lo que contesta una dirección si no se le dice que no, y aquí contesta llaves. */
  sinGuardar: boolean;
  conLimite: boolean;
}

export interface PaginaFalsa {
  id: string;
  name?: string;
  tasks?: string[];
}

/** Una cuenta de Instagram compartida sin página de Facebook: se le habla con la llave de la tienda. */
export interface InstagramFalso {
  id: string;
  username?: string;
}

/** Un número de WhatsApp. De `platform_type` Meta solo publica «CLOUD_API»: cualquier otro de una prueba es inventado. */
export interface NumeroFalso {
  id: string;
  display_phone_number?: string;
  is_on_biz_app?: boolean;
  platform_type?: string;
}

/** Una cuenta de WhatsApp compartida, con sus números. Los avisos son de la cuenta, no de cada número. */
export interface WhatsAppFalso {
  id: string;
  numeros?: readonly NumeroFalso[];
}

/** Lo que contesta en lugar de lo de siempre. Un Error es que no hubo respuesta. */
export type EnSuLugar = (peticion: PeticionAMeta) => Response | Error | undefined | void;

export interface OpcionesDeMeta {
  app: string;
  secreto: string;
  /** La dirección de regreso con la que se abrió la ventana. Null: la abrió el script, y el canje no lleva ninguna. */
  regreso: string | null;
  paginas?: readonly PaginaFalsa[];
  instagram?: readonly InstagramFalso[];
  /** La que se compartió al último va primero. */
  whatsapp?: readonly WhatsAppFalso[];
  /** Cuántas cuentas da por respuesta. */
  porRespuesta?: number;
  /** Si no se dicen, los de la red de la que hay cuentas. */
  permisos?: string[];
  /** Cuándo vence la llave, en segundos. Que 0 sea nunca, la documentación no lo dice. */
  vence?: number;
  portafolio?: string | null;
  /** De quién dice que es la llave: con esta ventana, de un usuario de sistema. Null: no lo dice. */
  usuario?: unknown;
  enSuLugar?: EnSuLugar;
}

export const PERMISOS_DE_MESSENGER = [
  "pages_messaging", "pages_manage_metadata", "pages_show_list", "pages_read_engagement", "business_management",
];
export const PERMISOS_DE_INSTAGRAM = ["instagram_basic", "instagram_manage_messages"];
export const PERMISOS_DE_WHATSAPP = ["whatsapp_business_management", "whatsapp_business_messaging"];
export const USUARIO_DE_SISTEMA = "122000000000001";
export const TAREAS = ["MESSAGING", "MODERATE", "CREATE_CONTENT", "ANALYZE"];
/** Los avisos que existen para una cuenta de Instagram. Con uno de otra red, Meta rechaza los demás. */
const AVISOS_DE_INSTAGRAM = ["messages", "message_reactions", "messaging_postbacks", "messaging_referral", "messaging_seen", "standby", "comments", "mentions"];

export const nuevaLlaveDeMeta = (): string => `EAAfalsa${randomBytes(24).toString("hex")}`;

/**
 * Un reloj que solo avanza cuando se le dice, y corta las esperas de AbortSignal.timeout que ya
 * se cumplieron. Con él, «Meta tardó cinco segundos» no tarda nada ni depende de la máquina.
 */
export function relojDeMentira(mock: { method: (objeto: typeof AbortSignal, metodo: "timeout", hacer: typeof AbortSignal.timeout) => unknown }) {
  let ahora = 0;
  const esperas: Array<{ hasta: number; corte: AbortController }> = [];
  mock.method(AbortSignal, "timeout", (ms: number) => {
    const corte = new AbortController();
    esperas.push({ hasta: ahora + ms, corte });
    return corte.signal;
  });
  return {
    ahora: () => ahora,
    pasar(ms: number): void {
      ahora += ms;
      for (const { hasta, corte } of esperas) if (hasta <= ahora) corte.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    },
  };
}

export function errorDeMeta(code: number, { subcodigo, status = 400, mensaje = "(#) error de prueba" }: { subcodigo?: number; status?: number; mensaje?: string } = {}): Response {
  const error = { message: mensaje, type: "OAuthException", code, ...(subcodigo ? { error_subcode: subcodigo } : {}), fbtrace_id: "AbCdEf" };
  return Response.json({ error }, { status });
}

/** Con los mensajes apagados y con una cuenta personal contesta el número de un permiso que falta. Aquí, sin subcódigo: solo cambia el texto. */
export const conMensajesApagados = (): Response =>
  errorDeMeta(200, { status: 403, mensaje: "(#200) The account owner has disabled access to Instagram Direct Messaging Outside of Instagram App." });
export const deCuentaPersonal = (): Response =>
  errorDeMeta(10, { status: 403, mensaje: "(#10) Access is denied because the instagram account type is not business or creator." });

const permisosDeSuRed = ({ whatsapp, instagram }: Pick<OpcionesDeMeta, "whatsapp" | "instagram">): string[] => {
  if (whatsapp) return PERMISOS_DE_WHATSAPP;
  return instagram ? PERMISOS_DE_INSTAGRAM : PERMISOS_DE_MESSENGER;
};

export function metaFalso({
  app, secreto, regreso, paginas = [], instagram, whatsapp, porRespuesta = 25,
  permisos = permisosDeSuRed({ whatsapp, instagram }), vence = 0, portafolio = null, usuario = USUARIO_DE_SISTEMA, enSuLugar,
}: OpcionesDeMeta) {
  const llave = nuevaLlaveDeMeta();
  /** La de cada página, que es otra. */
  const dePagina = new Map(paginas.map(({ id }) => [id, nuevaLlaveDeMeta()]));
  const peticiones: PeticionAMeta[] = [];
  const codigos = new Map<string, "sin_usar" | "usado">();
  /** El de la app. Aquí solo vale para el lote y para quitar los avisos de una página, que es donde la documentación lo pide. */
  const deLaApp = `${app}|${secreto}`;
  /** Las cuentas de Instagram que cambiaron en su app después de compartirse. */
  const [mensajesApagados, personales] = [new Set<string>(), new Set<string>()];
  /** Por cuenta: qué avisos recibe la app. De una de WhatsApp no se piden por nombre: si está, los recibe. */
  const avisos = new Map<string, string[]>();
  const enviados: Array<{ desde: string; cuerpo: Record<string, unknown> }> = [];

  const prueba = (de: string): string => createHmac("sha256", secreto).update(de).digest("hex");

  function canjear({ searchParams }: URL): Response {
    const codigo = searchParams.get("code") ?? "";
    if (searchParams.get("client_id") !== app || searchParams.get("client_secret") !== secreto) return errorDeMeta(1, { mensaje: "Error validating client secret." });
    // Estos tres subcódigos no están en la documentación: son los que se conocen de verlos.
    if (searchParams.get("redirect_uri") !== regreso) return errorDeMeta(100, { subcodigo: 36008 });
    const como = codigos.get(codigo);
    if (como === "usado") return errorDeMeta(100, { subcodigo: 36009 });
    if (como === undefined) return errorDeMeta(100, { subcodigo: 36007 });
    codigos.set(codigo, "usado");
    return Response.json({ access_token: llave, token_type: "bearer" });
  }

  /** Un lote contesta 200 y, dentro, lo de cada petición como texto. */
  function lote(cuerpo: URLSearchParams): Response {
    if (cuerpo.get("access_token") !== deLaApp) return errorDeMeta(190);
    const pedidas = JSON.parse(cuerpo.get("batch") ?? "[]") as Array<{ method: string; relative_url: string }>;
    const aCuales = whatsapp ? { target_ids: whatsapp.map(({ id }) => id) } : {};
    return Response.json(pedidas.map(({ relative_url }) => {
      const suya = new URLSearchParams(relative_url.split("?")[1]).get("input_token");
      const data = suya === llave
        ? { app_id: app, type: "SYSTEM_USER", application: "VICINO", is_valid: true, scopes: permisos, granular_scopes: permisos.map((scope) => ({ scope, ...aCuales })), expires_at: vence, ...(usuario === null ? {} : { user_id: usuario }) }
        : { is_valid: false, scopes: [], error: { code: 190, message: "Malformed access token" } };
      return { code: 200, body: JSON.stringify({ data }) };
    }));
  }

  function listar(cuentas: readonly object[], { pathname, searchParams }: URL): Response {
    const desde = Number(searchParams.get("after") ?? 0);
    const hasta = desde + Math.min(porRespuesta, Number(searchParams.get("limit") ?? 25));
    return Response.json({
      data: cuentas.slice(desde, hasta),
      paging: {
        cursors: { before: String(desde), after: String(hasta) },
        // El de verdad trae la llave en esta dirección.
        ...(hasta < cuentas.length ? { next: `https://graph.facebook.com${pathname}?access_token=${llave}&after=${hasta}` } : {}),
      },
    });
  }

  function dePaginaConcreta(id: string, resto: string | undefined, { metodo, bearer, cuerpo }: PeticionAMeta): Response {
    if (resto === undefined) return bearer === llave ? Response.json({ id, access_token: dePagina.get(id) }) : errorDeMeta(200);
    if (bearer !== dePagina.get(id)) return errorDeMeta(200, { mensaje: "(#200) Hace falta la llave de la página" });
    const mandado = JSON.parse(cuerpo ?? "{}") as Record<string, unknown>;
    if (resto === "messages") {
      enviados.push({ desde: id, cuerpo: mandado });
      return Response.json({ recipient_id: "1", message_id: `m_${randomUUID()}` });
    }
    if (metodo === "POST") {
      avisos.set(id, String(mandado.subscribed_fields).split(","));
      return Response.json({ success: true });
    }
    const suscritos = avisos.get(id);
    return Response.json({ data: [
      { id: "900000000000009", name: "Otra app", subscribed_fields: ["feed"] },
      ...(suscritos ? [{ id: app, name: "VICINO", subscribed_fields: suscritos }] : []),
    ] });
  }

  /** Dejar de recibir los avisos de una página. Si no se recibían, la documentación no dice qué contesta. */
  function quitarAvisosDe(pagina: string): Response {
    avisos.delete(pagina);
    return Response.json({ success: true, messaging_success: true });
  }

  /**
   * Escribir, leer conversaciones y quitar los avisos con el id de la cuenta en la ruta son las
   * direcciones de la guía de migración de Meta (26-dic-2026). Lo que contesta al quitarlos no lo
   * dice: se finge como en una página. Ver cuáles recibe la app también está ahí, sin decir qué
   * contesta: se rechaza, y nada puede depender de eso.
   */
  function deUnInstagram(id: string, resto: string | undefined, { metodo, url, bearer, cuerpo }: PeticionAMeta): Response {
    if (bearer !== llave) return errorDeMeta(200, { mensaje: "(#200) Hace falta la llave de la tienda" });
    if (personales.has(id)) return deCuentaPersonal();
    const mandado = JSON.parse(cuerpo ?? "{}") as Record<string, unknown>;
    if (metodo === "POST" && resto === "subscribed_apps") {
      const pedidos = String(mandado.subscribed_fields).split(",");
      if (!pedidos.every((aviso) => AVISOS_DE_INSTAGRAM.includes(aviso))) return errorDeMeta(100, { mensaje: "(#100) Param subscribed_fields no vale" });
      avisos.set(id, pedidos);
      return Response.json({ success: true });
    }
    if (metodo === "DELETE" && resto === "subscribed_apps") {
      avisos.delete(id);
      return Response.json({ success: true });
    }
    if (mensajesApagados.has(id)) return conMensajesApagados();
    if (metodo === "POST" && resto === "messages") {
      enviados.push({ desde: id, cuerpo: mandado });
      return Response.json({ recipient_id: "1", message_id: `ig_${randomUUID()}` });
    }
    if (metodo === "GET" && resto === "conversations" && url.searchParams.get("platform") === "instagram") {
      return Response.json({ data: [{ id: `conversacion_${randomUUID()}` }] });
    }
    return errorDeMeta(100, { mensaje: "(#100) Tried accessing nonexisting field" });
  }

  /** Ver y prender sus avisos no lleva cuerpo ni nombres. Quitarlos es de toda la cuenta. */
  function deUnaCuentaDeWhatsApp({ id, numeros = [] }: WhatsAppFalso, resto: string | undefined, { metodo, url, bearer, cuerpo }: PeticionAMeta): Response {
    if (bearer !== llave) return errorDeMeta(200, { mensaje: "(#200) Hace falta la llave de la tienda" });
    if (metodo === "GET" && resto === "phone_numbers") {
      return listar(numeros.map((numero) => ({ verified_name: "Una tienda", quality_rating: "GREEN", ...numero })), url);
    }
    if (resto !== "subscribed_apps") return errorDeMeta(100, { mensaje: "(#100) Tried accessing nonexisting field" });
    if (cuerpo !== null) return errorDeMeta(100, { mensaje: "(#100) Aquí no va ningún cuerpo" });
    if (metodo === "POST") avisos.set(id, []);
    if (metodo === "DELETE") avisos.delete(id);
    if (metodo !== "GET") return Response.json({ success: true });
    const conAvisos = [{ id: "900000000000009", name: "Otra app" }, ...(avisos.has(id) ? [{ id: app, name: "VICINO" }] : [])];
    return Response.json({ data: conAvisos.map((una) => ({ whatsapp_business_api_data: { ...una, link: "https://www.facebook.com/games/?app_id=1" } })) });
  }

  /** Solo da lo que se le pide por su nombre. */
  function deUnNumero(numero: NumeroFalso, resto: string | undefined, { metodo, url, bearer }: PeticionAMeta): Response {
    if (bearer !== llave) return errorDeMeta(200, { mensaje: "(#200) Hace falta la llave de la tienda" });
    if (metodo !== "GET" || resto !== undefined) return errorDeMeta(100, { mensaje: "(#100) Unsupported request" });
    const pedidos = (url.searchParams.get("fields") ?? "").split(",");
    return Response.json({ ...Object.fromEntries(Object.entries(numero).filter(([campo]) => pedidos.includes(campo))), id: numero.id });
  }

  function contestar(peticion: PeticionAMeta): Response {
    const { metodo, url, bearer, cuerpo } = peticion;
    const [, version = "", ...ruta] = url.pathname.split("/");
    if (!/^v\d+\.\d+$/.test(version)) return errorDeMeta(2500);
    if (ruta.join("/") === "oauth/access_token") return canjear(url);
    if (metodo === "POST" && ruta.length === 0) return lote(new URLSearchParams(cuerpo ?? ""));
    const [de = "", resto] = ruta;
    const quitaLosDeUnaPagina = metodo === "DELETE" && resto === "subscribed_apps" && dePagina.has(de);
    // Lo demás se pide con la llave de la tienda o con la de su página, y con su prueba.
    const suyas = quitaLosDeUnaPagina ? [deLaApp] : [llave, ...dePagina.values()];
    if (bearer === null || !suyas.includes(bearer)) return errorDeMeta(190, { mensaje: `Malformed access token ${bearer}` });
    if (url.searchParams.get("appsecret_proof") !== prueba(bearer)) return errorDeMeta(100, { mensaje: "Invalid appsecret_proof provided in the API argument" });
    if (quitaLosDeUnaPagina) return quitarAvisosDe(de);
    if (de === "me" && resto === "assigned_pages") return listar(paginas, url);
    if (de === "me" && resto === "assigned_instagram_accounts") return listar(instagram ?? [], url);
    if (de === "me") return Response.json({ id: USUARIO_DE_SISTEMA, ...(portafolio ? { client_business_id: portafolio } : {}) });
    if (dePagina.has(de)) return dePaginaConcreta(de, resto, peticion);
    const deWhatsApp = whatsapp?.find(({ id }) => id === de);
    if (deWhatsApp) return deUnaCuentaDeWhatsApp(deWhatsApp, resto, peticion);
    const numero = whatsapp?.flatMap(({ numeros = [] }) => numeros).find(({ id }) => id === de);
    if (numero) return deUnNumero(numero, resto, peticion);
    return instagram?.some(({ id }) => id === de) ? deUnInstagram(de, resto, peticion) : errorDeMeta(100, { subcodigo: 33 });
  }

  const hacerFetch: typeof fetch = async (entrada, opciones) => {
    opciones?.signal?.throwIfAborted();
    const autorizacion = new Headers(opciones?.headers).get("authorization");
    const peticion: PeticionAMeta = {
      metodo: opciones?.method ?? "GET",
      url: new URL(String(entrada)),
      bearer: autorizacion?.replace(/^Bearer /, "") ?? null,
      cuerpo: opciones?.body == null ? null : String(opciones.body),
      sinGuardar: opciones?.cache === "no-store",
      conLimite: opciones?.signal instanceof AbortSignal,
    };
    peticiones.push(peticion);
    const otra = enSuLugar?.(peticion);
    // Como fetch: si mientras tanto dejaron de esperar, no llega nada.
    opciones?.signal?.throwIfAborted();
    if (otra instanceof Error) throw otra;
    return otra ?? contestar(peticion);
  };

  return {
    fetch: hacerFetch,
    peticiones,
    avisos,
    enviados,
    mensajesApagados,
    personales,
    llave,
    /** Todo lo que no puede salir en ningún lado. */
    secretas: [llave, ...dePagina.values()],
    /** El código que da la ventana cuando la persona acepta. */
    nuevoCodigo(): string {
      const codigo = `codigo-${randomUUID()}`;
      codigos.set(codigo, "sin_usar");
      return codigo;
    },
    /** Las rutas pedidas, sin la versión ni lo que va tras el signo de interrogación. */
    pedidas: () => peticiones.map(({ metodo, url }) => `${metodo} ${url.pathname.replace(/^\/v\d+\.\d+\/?/, "/")}`),
  };
}
