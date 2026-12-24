import "server-only";

/**
 * Lo contrario de prenderAvisos: que Meta deje de mandar lo de una cuenta que su tienda suelta.
 *
 * Va en dos tiempos. Al darse de baja, la llave se abre antes de borrar, porque después ya no
 * está, y a Meta se le pide cuando la baja ya se hizo: lo que haga falta se queda dentro de la
 * función que se devuelve. Nada de esto impide soltar la cuenta: si Meta no contesta o no
 * quiere, la base ya no guarda lo que llegue, y en Sentry queda cuál es para quitárselos a mano.
 *
 * Los de una página se quitan con el token de la app y no hace falta la llave de la tienda; los
 * de un Instagram sin página, con ella. Por qué, en graph.ts.
 */
import * as Sentry from "@sentry/nextjs";
import { conTope } from "@/lib/auth/con-tope";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ClienteDeTienda } from "@/lib/whatsapp/graph";
import { CODIGO_LLAVE_EN_DUDA } from "@/lib/whatsapp/presentacion";
import { Llave, pruebaDelAppSecret } from "./cofre";
import { codigoDeLaBase, type CanalDeMeta } from "./conexiones";
import { direccionDeMeta, idDeAppMeta, secretoAppMeta } from "./config";
import { quitarAvisosDeInstagram, quitarSuscripcion } from "./graph";
import { llaveDeCanal, type LlaveDeCanal } from "./llave-de-canal";
import type { Red } from "./presentacion";

type Cuenta = Pick<CanalDeMeta, "id" | "cuenta_id" | "pagina_id">;

/** Contesta si se le llegó a pedir a Meta, aunque no haya querido. Nunca lanza. */
export type Apagar = () => Promise<boolean>;

const ESPERA_MS = 4_000;

type Paso = "configurar" | "llave" | "compartida" | "quitar";

/** Van el id de la cuenta en Meta, que es lo que hace falta para quitarlos, y el número. El texto de Meta no: puede repetir la llave. */
function avisar(paso: Paso, codigo: number | string | null, red: Red, { cuenta_id: cuentaEnMeta }: Cuenta): void {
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
 * Los avisos se prenden por página, y por la misma pueden llegar dos cuentas: se mira en todas
 * las tiendas y entre las del equipo. Una en pausa cuenta, porque sigue recibiendo.
 */
async function laUsaOtra({ id, pagina_id }: Cuenta): Promise<boolean> {
  const { data } = await createAdminClient().from("canales_meta").select("id, conexion").eq("pagina_id", pagina_id)
    .abortSignal(AbortSignal.timeout(ESPERA_MS)).throwOnError();
  return data.some((otra) => otra.id !== id && otra.conexion !== "desconectada");
}

async function pedirselo(pedido: ReturnType<typeof quitarSuscripcion>, red: Red, cuenta: Cuenta): Promise<true> {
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
  try {
    if (await laUsaOtra(cuenta)) return false;
  } catch (error) {
    // Sin saberlo se dejan: quitárselos a otra cuenta es peor que recibir de más.
    avisar("compartida", codigoDeLaBase(error), "messenger", cuenta);
    return false;
  }
  return pedirselo(quitarSuscripcion(app, cuenta.pagina_id), "messenger", cuenta);
}

/** Si la base se queda colgada se sigue sin la llave: quien suelta la cuenta, o se da de baja, no se queda esperando. */
async function abrirLaLlave({ id }: Cuenta, red: Red, tienda: string): Promise<LlaveDeCanal> {
  return conTope(llaveDeCanal({ id, origen: "vendedor" }, red, tienda), ESPERA_MS).catch(() => ({ ok: false, codigo: null }));
}

/** Solo para una cuenta que conectó su tienda. Lo que falte se dice al apagar: si al final no se suelta, no hay nada que contar. */
export async function prepararApagado(cuenta: Cuenta, red: Red, tienda: string): Promise<Apagar> {
  if (red === "messenger") return () => apagarLaPagina(cuenta);
  const llave = await abrirLaLlave(cuenta, red, tienda);
  if (llave.ok && llave.cliente) {
    const cliente = { ...llave.cliente, timeoutMs: ESPERA_MS };
    return () => pedirselo(quitarAvisosDeInstagram(cliente, cuenta.cuenta_id), red, cuenta);
  }
  return async () => {
    avisar("llave", llave.ok ? null : llave.codigo, red, cuenta);
    return false;
  };
}
