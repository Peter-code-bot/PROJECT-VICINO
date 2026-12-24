import "server-only";

/**
 * Lo que se le pregunta a Meta cuando la persona regresa de su ventana: la llave, de quién
 * es, qué permisos trae, qué cuentas deja usar y de qué portafolio es.
 *
 * Fuentes (Graph v27.0, developers.facebook.com, consultadas el 23-dic-2026):
 *   - canje: GET /oauth/access_token con client_id, client_secret, redirect_uri y code
 *     (documentation/facebook-login/guides/advanced/manual-flow). No documenta otra
 *     forma: por eso el App Secret va en la dirección, y observability/saneo-url.ts lo
 *     quita de lo que llega a Sentry. El ejemplo de Instagram no trae redirect_uri; se
 *     manda igual, porque la ventana es la misma y lo llevaba.
 *   - permisos y de quién es: GET /debug_token con la llave de la app, «{id}|{App Secret}»
 *     (docs/graph-api/reference/debug_token). Pide la otra llave en la dirección; dentro
 *     de un lote, esa dirección va en el cuerpo (docs/graph-api/batch-requests).
 *   - páginas: GET /me/assigned_pages. Es una lista del usuario de sistema, que es de
 *     quien es esta llave (docs/graph-api/reference/system-user/assigned_pages).
 *   - cuentas de Instagram: GET /me/assigned_instagram_accounts
 *     (documentation/instagram-platform/instagram-api-with-unified-login/get-started).
 *   - portafolio: GET /me?fields=client_business_id
 *     (documentation/facebook-login/facebook-login-for-business).
 *
 * Y para WhatsApp (documentation/business-messaging/whatsapp, consultada el 24-dic-2026):
 *   - canje: el mismo, sin redirect_uri, como el ejemplo de Meta. Ninguna página dice si
 *     cuando la ventana la abre el script hay que omitirlo
 *     (embedded-signup/onboarding-customers-as-a-tech-provider).
 *   - cuentas de WhatsApp: en debug_token, los target_ids de whatsapp_business_management,
 *     la más nueva primero (solution-providers/manage-accounts).
 *   - números: GET /{cuenta}/phone_numbers, y de cada uno, GET
 *     /{número}?fields=is_on_biz_app,platform_type
 *     (embedded-signup/onboarding-business-app-users).
 *
 * De lo que conteste Meta solo sale de aquí lo que se nombra: a Sentry van el paso y sus
 * números, nunca su texto, que puede repetir la llave.
 */
import { z } from "zod";
import { pedirAGraph, type ClienteDeTienda } from "@/lib/whatsapp/graph";
import { CODIGO_CUENTA_PERSONAL, CODIGO_LLAVE_EN_DUDA } from "@/lib/whatsapp/presentacion";
import { Llave, pruebaDelAppSecret } from "./cofre";
import { RE_ID_DE_META } from "./config";
import type { RedConectable } from "./estados-de-conexion";
import type { MotivoDelViaje } from "./finales-del-viaje";
import { EN_LA_NUBE } from "./graph";
import { codigoPorElTexto, motivoDeMeta } from "./presentacion";
import { reportarPaso, type Paso } from "./viaje";

/** La app de Meta de VICINO, y por dónde se le habla. */
export interface AppDeMeta {
  id: string;
  secreto: string;
  version: string;
  baseUrl: string;
  fetch: typeof fetch;
}

/**
 * Una de las que se pueden elegir al confirmar, como la guarda la base. Un Instagram compartido así no
 * tiene página. En WhatsApp es un número: `waba_id` es su cuenta, y `convive`, que se sigue usando en el teléfono.
 */
export type CuentaDeMeta = { cuenta_id: string; nombre: string | null; pagina_id?: string; waba_id?: string; convive?: boolean };

/** Sobre qué dio cada permiso. */
export type Alcances = ReadonlyArray<{ scope: string; target_ids?: string[] }>;

/** Lo que contestó Meta, o cómo termina el viaje. */
export type DeMeta<T> = { dio: T } | { motivo: MotivoDelViaje };

interface Contestado {
  status: number;
  json: unknown;
}

const ESPERA_MS = 10_000;
const MAXIMO_DE_CUENTAS = 100;
/** Una lista de Meta puede decir siempre que hay más. */
const MAXIMO_DE_VUELTAS = 10;
/** De WhatsApp se pregunta por cada número: con más no daría tiempo. */
const MAXIMO_DE_WHATSAPPS = 5;
const MAXIMO_DE_NUMEROS = 20;

/** Un código que ya no vale: 100. Que ese mismo número sea de la dirección de regreso lo dice un subcódigo sin documentar. */
const PARAMETRO_QUE_NO_VALE = 100;
const OTRO_REGRESO = 36008;
const LLAVE_RECHAZADA = 190;

const errorSchema = z.looseObject({
  error: z.looseObject({
    code: z.number().int(),
    error_subcode: z.number().int().optional().catch(undefined),
    message: z.string().optional().catch(undefined),
  }),
});
const canjeSchema = z.looseObject({
  // En cuanto se lee, dentro de su caja.
  access_token: z.string().min(1).transform((valor) => new Llave(valor)),
  expires_in: z.number().positive().optional().catch(undefined),
});
const loteSchema = z.tuple([z.looseObject({ body: z.string() })]);
const permisosSchema = z.looseObject({
  data: z.looseObject({
    app_id: z.string(), is_valid: z.literal(true), scopes: z.array(z.string()), expires_at: z.number().optional().catch(undefined),
    user_id: z.string().regex(RE_ID_DE_META).optional().catch(undefined),
    granular_scopes: z.array(z.looseObject({ scope: z.string(), target_ids: z.array(z.string()).optional().catch(undefined) })).catch([]),
  }),
});
const siguienteSchema = z.looseObject({ next: z.string().optional(), cursors: z.looseObject({ after: z.string().optional() }).optional() }).optional();
const paginaSchema = z.looseObject({ id: z.string(), name: z.string().optional().catch(undefined), tasks: z.array(z.string()).optional() });
const instagramSchema = z.looseObject({ id: z.string(), username: z.string().optional().catch(undefined) });
const numeroSchema = z.looseObject({ id: z.string(), display_phone_number: z.string().optional().catch(undefined) });
const dondeFuncionaSchema = z.looseObject({ platform_type: z.string(), is_on_biz_app: z.boolean().optional().catch(undefined) });

const esBuena = (r: Contestado | null): boolean => r !== null && r.status >= 200 && r.status < 300;
const errorDe = (r: Contestado | null) => errorSchema.safeParse(r?.json).data?.error ?? null;

/** «100/36007»: lo único de un fallo de Meta que llega a Sentry. */
function numerosDe(r: Contestado | null): string {
  if (r === null) return "sin_respuesta";
  const error = errorDe(r);
  if (error) return error.error_subcode ? `${error.code}/${error.error_subcode}` : String(error.code);
  return esBuena(r) ? "forma_inesperada" : `http_${r.status}`;
}

function sinEntender(paso: Paso, codigo: string): { motivo: MotivoDelViaje } {
  reportarPaso(paso, codigo);
  return { motivo: "meta_no_responde" };
}

function leerJson(texto: string): unknown {
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

/** Null: no contestó. El error se tira, porque puede llevar la dirección. */
async function llamar({ fetch: hacerFetch, baseUrl, version }: AppDeMeta, ruta: string, opciones: RequestInit = {}): Promise<Contestado | null> {
  try {
    const respuesta = await hacerFetch(`${baseUrl}/${version}${ruta}`, { ...opciones, signal: AbortSignal.timeout(ESPERA_MS), cache: "no-store" });
    return { status: respuesta.status, json: leerJson(await respuesta.text()) };
  } catch {
    return null;
  }
}

/** El código de la vuelta por la llave. Vale una vez. `regreso` es la dirección con la que se abrió la ventana; null, si la abrió el script. */
export async function cambiarCodigo(
  app: AppDeMeta,
  codigo: string,
  regreso: string | null,
): Promise<DeMeta<{ llave: Llave; vence: Date | null }>> {
  const parametros = new URLSearchParams({
    client_id: app.id, client_secret: app.secreto, ...(regreso === null ? {} : { redirect_uri: regreso }), code: codigo,
  });
  const r = await llamar(app, `/oauth/access_token?${parametros}`);
  const canje = canjeSchema.safeParse(r?.json);
  if (esBuena(r) && canje.success) {
    const { access_token: llave, expires_in: segundos } = canje.data;
    return { dio: { llave, vence: segundos === undefined ? null : new Date(Date.now() + segundos * 1000) } };
  }
  const { motivo } = sinEntender("canjear", numerosDe(r));
  const error = errorDe(r);
  const yaNoVale = r !== null && r.status < 500 && error?.code === PARAMETRO_QUE_NO_VALE && error.error_subcode !== OTRO_REGRESO;
  return { motivo: yaNoVale ? "codigo_vencido" : motivo };
}

/** Los permisos que dio de verdad y sobre qué, cuándo vence la llave (null: Meta no puso fecha) y de quién es, si lo dice. */
export async function permisosDeLaLlave(
  app: AppDeMeta,
  llave: Llave,
): Promise<DeMeta<{ permisos: string[]; alcances: Alcances; vence: Date | null; usuario: string | undefined }>> {
  const deLaApp = new Llave(`${app.id}|${app.secreto}`);
  const cuerpo = new URLSearchParams({
    access_token: deLaApp.revelar(),
    appsecret_proof: pruebaDelAppSecret(deLaApp, app.secreto),
    include_headers: "false",
    batch: JSON.stringify([{ method: "GET", relative_url: `debug_token?input_token=${encodeURIComponent(llave.revelar())}` }]),
  });
  const r = await llamar(app, "", { method: "POST", body: cuerpo });
  const lote = loteSchema.safeParse(r?.json);
  const leidos = permisosSchema.safeParse(lote.success ? leerJson(lote.data[0].body) : null);
  if (!esBuena(r) || !leidos.success) return sinEntender("permisos", numerosDe(r));
  const { app_id: suApp, scopes: permisos, granular_scopes: alcances, expires_at: vence, user_id: usuario } = leidos.data.data;
  if (suApp !== app.id) return sinEntender("permisos", "de_otra_app");
  return { dio: { permisos, alcances, vence: vence ? new Date(vence * 1000) : null, usuario } };
}

/** Quien pregunta con la llave recién dada. Si Meta la rechaza, todavía no hay cuenta donde anotarlo. */
export const conSuLlave = ({ secreto, version, baseUrl, fetch: hacerFetch }: AppDeMeta, llave: Llave): ClienteDeTienda => ({
  version,
  baseUrl,
  fetch: hacerFetch,
  timeoutMs: ESPERA_MS,
  token: llave,
  tienda: { prueba: (de) => pruebaDelAppSecret(de, secreto), rechazada: async () => CODIGO_LLAVE_EN_DUDA },
});

async function preguntar(cliente: ClienteDeTienda, ruta: string): Promise<Contestado | null> {
  const r = await pedirAGraph(cliente, { metodo: "GET", ruta });
  return r.red === undefined ? r : null;
}

/**
 * Una lista de lo que compartió, hasta reunir cien que sirvan. Con una parte sin leer no se
 * da ninguna: podría faltar justo la que busca.
 */
async function leerLista<T extends { id: string }>(
  cliente: ClienteDeTienda,
  red: RedConectable,
  lista: string,
  una: z.ZodType<T>,
  sirve: (esta: T) => boolean = () => true,
): Promise<DeMeta<{ todas: T[]; sirven: T[] }>> {
  const parteSchema = z.looseObject({ data: z.array(una), paging: siguienteSchema });
  const leidas = new Map<string, T>();
  const lasQueSirven = () => [...leidas.values()].filter(sirve);
  let despues: string | undefined;
  for (let vuelta = 0; vuelta < MAXIMO_DE_VUELTAS; vuelta += 1) {
    const desde = despues === undefined ? "" : `&after=${encodeURIComponent(despues)}`;
    const r = await preguntar(cliente, `${lista}&limit=${MAXIMO_DE_CUENTAS}${desde}`);
    const parte = parteSchema.safeParse(r?.json);
    if (!esBuena(r) || !parte.success) return noSeLeyo(r, red);
    for (const esta of parte.data.data) if (RE_ID_DE_META.test(esta.id)) leidas.set(esta.id, esta);
    // `next` trae la llave en la dirección: solo se mira si está, y se sigue con el cursor.
    const { next, cursors } = parte.data.paging ?? {};
    despues = next ? cursors?.after : undefined;
    if (despues === undefined || lasQueSirven().length >= MAXIMO_DE_CUENTAS) break;
  }
  return { dio: { todas: [...leidas.values()], sirven: lasQueSirven().slice(0, MAXIMO_DE_CUENTAS) } };
}

/** Las tareas de una página salen en la referencia con estos nombres, y también con PROFILE_PLUS_ delante. */
const PARA_CONTESTAR = ["MESSAGING", "FULL_CONTROL"];
/** Con una de estas se prenden los avisos, que es como se lee. */
const PARA_LEER = ["MODERATE", "MANAGE", "CREATE_CONTENT", "FULL_CONTROL"];
const tiene = (tareas: readonly string[], cuales: readonly string[]): boolean =>
  tareas.some((tarea) => cuales.includes(tarea.replace(/^PROFILE_PLUS_/, "")));

/**
 * Las páginas que compartió y donde se puede leer y contestar, hasta cien. Que la lista
 * assigned_pages valga con la llave de esta ventana es lo que se deduce de la referencia;
 * no lo dice con esas palabras.
 */
export async function paginasCompartidas(cliente: ClienteDeTienda): Promise<DeMeta<CuentaDeMeta[]>> {
  const seContesta = ({ tasks = [] }: z.infer<typeof paginaSchema>) => tiene(tasks, PARA_CONTESTAR) && tiene(tasks, PARA_LEER);
  const leidas = await leerLista(cliente, "messenger", "me/assigned_pages?fields=id,name,tasks", paginaSchema, seContesta);
  if ("motivo" in leidas) return leidas;
  const { todas, sirven } = leidas.dio;
  if (sirven.length > 0 || todas.length === 0) {
    return { dio: sirven.map(({ id, name }) => ({ cuenta_id: id, nombre: name?.trim() || null, pagina_id: id })) };
  }
  // Hay páginas y en ninguna se puede. Si Meta no dijo qué se puede hacer, no se sabe.
  if (todas.every(({ tasks }) => tasks === undefined)) return sinEntender("cuentas", "sin_tareas");
  reportarPaso("cuentas", "ninguna_deja_contestar");
  return { dio: [] };
}

/** Las cuentas de Instagram que compartió, hasta cien, con su @usuario. Se deja elegir cualquiera: Meta no dice aquí en cuáles se puede contestar. */
export async function cuentasDeInstagram(cliente: ClienteDeTienda): Promise<DeMeta<CuentaDeMeta[]>> {
  const leidas = await leerLista(cliente, "instagram", "me/assigned_instagram_accounts?fields=id,username", instagramSchema);
  if ("motivo" in leidas) return leidas;
  return { dio: leidas.dio.sirven.map(({ id, username }) => ({ cuenta_id: id, nombre: username?.trim() ? `@${username.trim()}` : null })) };
}

/**
 * Los números de WhatsApp que compartió y que ya funcionan en la nube, hasta veinte. Los que no están en
 * la app del teléfono y no se han registrado pedirían un PIN: no se ofrecen.
 */
export async function numerosDeWhatsApp(cliente: ClienteDeTienda, alcances: Alcances): Promise<DeMeta<CuentaDeMeta[]>> {
  const compartidas = alcances.find(({ scope }) => scope === "whatsapp_business_management")?.target_ids;
  if (!compartidas) return sinEntender("cuentas", "sin_target_ids");
  const cuentas = compartidas.filter((id) => RE_ID_DE_META.test(id)).slice(0, MAXIMO_DE_WHATSAPPS);
  const sirven: CuentaDeMeta[] = [];
  let vistos = 0;
  let sinLeer: { motivo: MotivoDelViaje } | null = null;
  for (const [i, waba] of cuentas.entries()) {
    const suyos = await losQueSirven(cliente, waba, MAXIMO_DE_NUMEROS - vistos);
    if ("motivo" in suyos) {
      // La primera es la más nueva: sin leerla podría faltar justo la que busca. Una vieja que ya no abre no estorba.
      if (i === 0) return suyos;
      sinLeer = suyos;
      continue;
    }
    vistos += suyos.dio.vistos;
    sirven.push(...suyos.dio.sirven);
    if (vistos >= MAXIMO_DE_NUMEROS) break;
  }
  if (sirven.length === 0 && sinLeer) return sinLeer;
  // Meta solo publica el valor de los que ya funcionan: si dejara de ser ese, se nota aquí.
  if (sirven.length === 0 && vistos > 0) reportarPaso("cuentas", "ninguno_en_la_nube");
  return { dio: sirven };
}

/** De una cuenta de WhatsApp. Con un número sin leer no se da ninguno, como en las listas. */
async function losQueSirven(cliente: ClienteDeTienda, waba: string, caben: number): Promise<DeMeta<{ vistos: number; sirven: CuentaDeMeta[] }>> {
  const leidos = await leerLista(cliente, "whatsapp", `${waba}/phone_numbers?fields=id,display_phone_number`, numeroSchema);
  if ("motivo" in leidos) return leidos;
  const vistos = leidos.dio.sirven.slice(0, caben);
  const sirven: CuentaDeMeta[] = [];
  for (const { id, display_phone_number: numero } of vistos) {
    const r = await preguntar(cliente, `${id}?fields=is_on_biz_app,platform_type`);
    const donde = dondeFuncionaSchema.safeParse(r?.json);
    if (!esBuena(r) || !donde.success) return noSeLeyo(r, "whatsapp");
    if (donde.data.platform_type !== EN_LA_NUBE) continue;
    sirven.push({ cuenta_id: id, nombre: numero?.trim() || null, waba_id: waba, convive: donde.data.is_on_biz_app === true });
  }
  return { dio: { vistos: vistos.length, sirven } };
}

/** Una cuenta personal o un permiso que falta los puede arreglar la persona; lo demás, no. */
function noSeLeyo(r: Contestado | null, red: RedConectable): { motivo: MotivoDelViaje } {
  if (codigoPorElTexto(red, errorDe(r)?.message ?? "") === CODIGO_CUENTA_PERSONAL) return { motivo: "cuenta_personal" };
  const { motivo } = sinEntender("cuentas", numerosDe(r));
  const codigo = errorDe(r)?.code;
  const deUnPermiso = codigo !== undefined && codigo !== LLAVE_RECHAZADA && motivoDeMeta(codigo) === "permiso";
  return { motivo: deUnPermiso ? "falta_permiso" : motivo };
}

/** El portafolio dueño de lo que compartió. Mejor esfuerzo: sin él se conecta igual. */
export async function portafolioDe(cliente: ClienteDeTienda): Promise<string | undefined> {
  const r = await preguntar(cliente, "me?fields=client_business_id");
  if (!esBuena(r)) {
    reportarPaso("portafolio", numerosDe(r));
    return undefined;
  }
  const id = z.looseObject({ client_business_id: z.string().regex(RE_ID_DE_META) }).safeParse(r?.json);
  return id.data?.client_business_id;
}
