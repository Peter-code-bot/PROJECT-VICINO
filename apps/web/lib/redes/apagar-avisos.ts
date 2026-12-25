import "server-only";

/**
 * Lo contrario de prenderAvisos: que Meta deje de mandar lo de una cuenta que su tienda suelta.
 *
 * Va en dos tiempos. Al darse de baja, la llave se abre antes de borrar, porque después ya no
 * está, y a Meta se le pide cuando la baja ya se hizo: lo que haga falta se queda dentro de la
 * función que se devuelve. Nada de esto impide soltar la cuenta: si Meta no contesta o no
 * quiere, la base ya no guarda lo que llegue (la de WhatsApp, con la migración 20261229000400, que
 * se pide antes de encenderlo), y en Sentry queda cuál es para quitárselos a mano.
 *
 * Los de una página se quitan con el token de la app y no hace falta la llave de la tienda; los
 * de un Instagram sin página y los de WhatsApp, con ella. Por qué, en graph.ts.
 */
import * as Sentry from "@sentry/nextjs";
import { conTope } from "@/lib/auth/con-tope";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import { CODIGO_LLAVE_EN_DUDA } from "@/lib/whatsapp/presentacion";
import { Llave, pruebaDelAppSecret } from "./cofre";
import { codigoDeLaBase, type CanalDeMeta } from "./conexiones";
import { direccionDeMeta, idDeAppMeta, secretoAppMeta } from "./config";
import type { RedConectable } from "./estados-de-conexion";
import { quitarAvisosDeInstagram, quitarAvisosDeWhatsApp, quitarSuscripcion } from "./graph";
import { llaveDeCanal, type LlaveDeCanal } from "./llave-de-canal";
import { antesDe } from "./topes";

type Cuenta = Pick<CanalDeMeta, "id" | "cuenta_id" | "pagina_id">;

/** Contesta si se le llegó a pedir a Meta, aunque no haya querido. Nunca lanza. */
export type Apagar = () => Promise<boolean>;

const ESPERA_MS = 4_000;

type Paso = "configurar" | "llave" | "compartida" | "quitar";

/** Van el id de donde se prendieron en Meta, que es lo que hace falta para quitarlos, y el número. El texto de Meta no: puede repetir la llave. */
function avisar(paso: Paso, codigo: number | string | null, red: RedConectable, { pagina_id: cuentaEnMeta }: Cuenta): void {
  Sentry.captureMessage("Meta puede seguir avisando de una cuenta que su tienda soltó", {
    level: "warning",
    tags: { action: "apagarAvisos", red, paso, codigo: String(codigo ?? "sin_codigo") },
    extra: { cuentaEnMeta },
  });
}

/** El token de la app se cuida como la llave de una tienda: va en la cabecera y con su prueba. */
function comoLaApp(): ClienteDeTienda | null {
  const [app, secreto] = [idDeAppMeta(), secretoAppMeta()];
  if (!app || !secreto) return null;
  return {
    ...direccionDeMeta(),
    timeoutMs: ESPERA_MS,
    token: new Llave(`${app}|${secreto}`),
    tienda: { prueba: (de) => pruebaDelAppSecret(de, secreto), rechazada: async () => CODIGO_LLAVE_EN_DUDA },
  };
}

/**
 * Los avisos se prenden por página o por cuenta de WhatsApp, y por la misma pueden llegar dos
 * cuentas: se mira en todas las tiendas y entre las del equipo. Una en pausa cuenta, porque
 * sigue recibiendo.
 */
async function quienesReciben({ pagina_id: donde }: Cuenta, red: RedConectable): Promise<string[]> {
  const [admin, hasta] = [createAdminClient(), AbortSignal.timeout(ESPERA_MS)];
  const { data } = red === "whatsapp"
    ? await admin.from("canales_whatsapp").select("id, conexion").eq("waba_id", donde).abortSignal(hasta).throwOnError()
    : await admin.from("canales_meta").select("id, conexion").eq("pagina_id", donde).abortSignal(hasta).throwOnError();
  return data.filter(({ conexion }) => conexion !== "desconectada").map(({ id }) => id);
}

/** Sin saberlo se dejan: quitárselos a otra cuenta es peor que recibir de más. */
async function esSoloSuya(red: RedConectable, cuenta: Cuenta, preguntar: () => Promise<boolean>): Promise<boolean> {
  try {
    return await preguntar();
  } catch (error) {
    avisar("compartida", codigoDeLaBase(error), red, cuenta);
    return false;
  }
}

async function pedirselo(pedido: ReturnType<typeof quitarSuscripcion>, red: RedConectable, cuenta: Cuenta): Promise<true> {
  const quitados = await pedido;
  if (!quitados.ok) avisar("quitar", quitados.codigo, red, cuenta);
  return true;
}

async function apagarLaPagina(cuenta: Cuenta): Promise<boolean> {
  const app = comoLaApp();
  if (!app) {
    avisar("configurar", null, "messenger", cuenta);
    return false;
  }
  const sola = await esSoloSuya("messenger", cuenta, async () => (await quienesReciben(cuenta, "messenger")).every((id) => id === cuenta.id));
  return sola && pedirselo(quitarSuscripcion(app, cuenta.pagina_id), "messenger", cuenta);
}

function apagarConSuLlave(suya: ClienteDeTienda, cuenta: Cuenta, red: "instagram" | "whatsapp"): Promise<true> {
  const quitar = red === "whatsapp" ? quitarAvisosDeWhatsApp : quitarAvisosDeInstagram;
  return pedirselo(quitar({ ...suya, timeoutMs: ESPERA_MS }, cuenta.pagina_id), red, cuenta);
}

/** Si la base se queda colgada se sigue sin la llave: quien suelta la cuenta, o se da de baja, no se queda esperando. */
async function abrirLaLlave({ id }: Cuenta, red: RedConectable, tienda: string): Promise<LlaveDeCanal> {
  return conTope(llaveDeCanal({ id, origen: "vendedor" }, red, tienda), ESPERA_MS).catch(() => ({ ok: false, codigo: null }));
}

/** Solo un «no» de la base deja quitarlos: en esa cuenta puede haber un número de otra tienda, o uno del equipo. */
async function nadieMasLaUsa({ pagina_id }: Cuenta, tienda: string): Promise<boolean> {
  const pregunta = createAdminClient().rpc("otra_tienda_usa_la_cuenta_de_whatsapp", { p_negocio_id: tienda, p_waba_id: pagina_id });
  const { data, error } = await antesDe(AbortSignal.timeout(ESPERA_MS), pregunta);
  if (error) throw error;
  return data === false;
}

/** Solo para una cuenta que conectó su tienda. Lo que falte se dice al apagar: si al final no se suelta, no hay nada que contar. */
export async function prepararApagado(cuenta: Cuenta, red: RedConectable, tienda: string): Promise<Apagar> {
  if (red === "messenger") return () => apagarLaPagina(cuenta);
  const llave = await abrirLaLlave(cuenta, red, tienda);
  return async () => {
    if (red === "whatsapp" && !(await esSoloSuya(red, cuenta, () => nadieMasLaUsa(cuenta, tienda)))) return false;
    if (llave.ok && llave.cliente) return apagarConSuLlave(llave.cliente, cuenta, red);
    avisar("llave", llave.ok ? null : llave.codigo, red, cuenta);
    return false;
  };
}

/**
 * Para después de prenderlos, si no quedó anotado: mientras tanto su tienda pudo soltarla o darse
 * de baja, y entonces ya nadie se los quitaría. Contesta si ya no era de nadie. La que volvió a
 * conectar, ella u otra tienda, se queda como está. `suya` es la llave con que se prendieron.
 */
export async function apagarSiYaNoEsDeNadie(cuenta: Cuenta, red: RedConectable, suya: ClienteDeTienda): Promise<boolean> {
  try {
    if ((await quienesReciben(cuenta, red)).length > 0) return false;
  } catch (error) {
    // Lo normal es que siga siendo suya: se dejan.
    Sentry.captureException(error, { tags: { action: "apagarAvisos", red, paso: "releer" }, extra: { cuentaEnMeta: cuenta.pagina_id } });
    return false;
  }
  await (red === "messenger" ? apagarLaPagina(cuenta) : apagarConSuLlave(suya, cuenta, red));
  return true;
}
