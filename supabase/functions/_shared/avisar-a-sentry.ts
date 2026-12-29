// El aviso a Sentry de las funciones que no son de pagos. Es un fetch y no el SDK de
// pagos/sentry.ts, que haria mas lento el arranque de send-push.
//
// De una falla salen la funcion, el paso, el estado HTTP, el codigo y cuantos fallaron. El
// texto de un error nunca: puede llevar datos de una persona. Sin SENTRY_DSN no se manda nada.

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

/**
 * Deja dicho que fallo: el paso (fijo, en minusculas y con _), el error y cuantos fallaron. Vale
 * el ultimo. Con null, lo que paso era de esperarse y no se avisa aunque conteste 5xx.
 */
export type Anotar = (paso: string | null, error?: unknown, cuantos?: number) => void;

interface Fallo {
  paso: string;
  codigo?: string;
  cuantos?: number;
}

const DSN = /^https:\/\/(\w+)@([\w.-]+(?::\d+)?)\/(\d+)$/;
const PLAZO_MS = 2_000;
/** SQLSTATE, codigo de PostgREST, estado HTTP o clase del error. Lo que no tenga esa forma no sale. */
const CODIGO = /^(?:(?=.*\d)[0-9A-Z]{5}|PGRST\w{3}|[1-5]\d\d|[A-Za-z]{1,40}Error)$/;

function codigoDe(error: unknown): string | undefined {
  const { code, status, name } = (error ?? {}) as Record<string, unknown>;
  return [code, status, name]
    .map((valor) => typeof valor === "number" ? String(valor) : valor)
    .find((valor): valor is string => typeof valor === "string" && CODIGO.test(valor));
}

function enviar(funcion: string, estado: number, { paso, codigo, cuantos }: Fallo): void {
  try {
    const [, llave, servidor, proyecto] = DSN.exec(Deno.env.get("SENTRY_DSN")?.trim() ?? "") ?? [];
    if (!llave) return;
    const evento = {
      event_id: crypto.randomUUID().replaceAll("-", ""),
      timestamp: Date.now() / 1000,
      platform: "other",
      level: "error",
      // Lo que separa staging de produccion en las funciones es el modo de los pagos.
      environment: Deno.env.get("PAGOS_MODO")?.trim() === "prueba" ? "staging" : "production",
      message: `${funcion}: ${paso}`,
      fingerprint: [funcion, paso, codigo ?? ""],
      tags: { funcion, paso, estado: String(estado), codigo },
      extra: { cuantos },
    };
    const envio = fetch(`https://${servidor}/api/${proyecto}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=vicino-funciones/1.0, sentry_key=${llave}`,
      },
      body: `${JSON.stringify({ event_id: evento.event_id })}\n{"type":"event"}\n${JSON.stringify(evento)}\n`,
      signal: AbortSignal.timeout(PLAZO_MS),
    }).then((respuesta) => respuesta.body?.cancel()).catch(() => {});
    // Al fondo: la respuesta no lo espera.
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(envio);
  } catch {
    // La falla ya quedo en el registro de la funcion.
  }
}

/**
 * Envuelve el manejador de una funcion: si contesta 5xx, si truena o si anoto una falla, avisa
 * una sola vez. Lo que contesta, o lo que lanza, sale igual.
 */
export function conAviso(
  funcion: string,
  atender: (req: Request, anotar: Anotar) => Promise<Response>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    let fallo: Fallo | null | undefined;
    let estado: number | undefined;
    let avisado = false;
    const avisar = () => {
      if (avisado || estado === undefined || fallo === null || (!fallo && estado < 500)) return;
      avisado = true;
      enviar(funcion, estado, fallo ?? { paso: "sin_detalle" });
    };
    const anotar: Anotar = (paso, error, cuantos) => {
      fallo = paso === null ? null : { paso, codigo: codigoDe(error), cuantos };
      // Lo que falla en el fondo, ya contestado, avisa aqui.
      avisar();
    };
    try {
      const respuesta = await atender(req, anotar);
      estado = respuesta.status;
      avisar();
      return respuesta;
    } catch (error) {
      estado = 500;
      anotar("inesperado", error);
      throw error;
    }
  };
}
