/**
 * sinTextoDelFallo: el chat de otra cuenta nunca muestra el texto de un
 * rechazo (el del llavero seria «Sesion de cuenta no disponible (sin_red)»).
 * Al mandar, el rechazo pasa a ser el aviso generico y el { error } resuelto
 * pasa tal cual; al cargar anteriores todo error es el generico.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AccionesDelChat } from "./acciones-de-otra-cuenta";
import type { ResultadoAnteriores } from "./nucleos/anteriores";
import type { ResultadoEnviar } from "./nucleos/enviar";
import { AVISO_ANTERIORES, AVISO_ENVIAR, sinTextoDelFallo } from "./sin-texto-del-fallo";

const CHAT = "eeeeeeee-0000-4000-8000-00000000000e";
const CURSOR = "2026-12-06T12:00:00.000Z";
const DEL_LLAVERO = new Error("Sesion de cuenta no disponible (sin_red)");

function acciones(
  enviar: (...args: Parameters<AccionesDelChat["enviar"]>) => Promise<ResultadoEnviar>,
  anteriores: (...args: Parameters<AccionesDelChat["anteriores"]>) => Promise<ResultadoAnteriores>,
): AccionesDelChat {
  return { enviar, anteriores };
}

const NUNCA_ENVIA = async (): Promise<ResultadoEnviar> => assert.fail("no se manda");
const NUNCA_PAGINA = async (): Promise<ResultadoAnteriores> => assert.fail("no se pagina");

test("los avisos son los que el chat ya da", () => {
  assert.equal(AVISO_ENVIAR, "No se pudo enviar el mensaje");
  // El de useInfiniteCursor cuando la accion rechaza sin mensaje.
  assert.equal(AVISO_ANTERIORES, "No se pudo cargar mas contenido");
});

test("enviar: un rechazo pasa a ser el aviso generico, sin su texto", async () => {
  const envuelta = sinTextoDelFallo(acciones(async () => Promise.reject(DEL_LLAVERO), NUNCA_PAGINA));
  assert.deepEqual(await envuelta.enviar(CHAT, "hola", []), { error: AVISO_ENVIAR });
  // Lo que rechaza sin ser un Error tampoco llega a la persona.
  const sinError = sinTextoDelFallo(acciones(async () => Promise.reject("texto suelto"), NUNCA_PAGINA));
  assert.deepEqual(await sinError.enviar(CHAT, "hola", []), { error: AVISO_ENVIAR });
});

test("enviar: el { error } resuelto y el envio bueno pasan tal cual, con todos sus argumentos", async () => {
  const vencida: ResultadoEnviar = { error: "La sesión de Tacos Lupe venció. Vuelve a entrar." };
  const recibidos: unknown[][] = [];
  const envuelta = sinTextoDelFallo(
    acciones(async (...args) => {
      recibidos.push(args);
      return vencida;
    }, NUNCA_PAGINA),
  );
  assert.equal(await envuelta.enviar(CHAT, "hola", [], "producto", "respuesta"), vencida);
  assert.deepEqual(recibidos, [[CHAT, "hola", [], "producto", "respuesta"]]);

  const enviado: ResultadoEnviar = { success: true, data: { id: "mensaje" } };
  const buena = sinTextoDelFallo(acciones(async () => enviado, NUNCA_PAGINA));
  assert.equal(await buena.enviar(CHAT, "hola", []), enviado);
});

test("anteriores: un rechazo da una pagina vacia con el aviso generico", async () => {
  const envuelta = sinTextoDelFallo(acciones(NUNCA_ENVIA, async () => Promise.reject(DEL_LLAVERO)));
  assert.deepEqual(await envuelta.anteriores(CHAT, CURSOR, 30), { items: [], nextCursor: null, error: AVISO_ANTERIORES });
});

test("anteriores: un { error } resuelto tambien es el generico; la pagina buena pasa tal cual", async () => {
  // PostgREST resuelve el fallo de red o del llavero como { error: "<nombre>: <mensaje>" }.
  const conError: ResultadoAnteriores = { items: [], nextCursor: CURSOR, error: "TypeError: fetch failed" };
  const recibidos: unknown[][] = [];
  const envuelta = sinTextoDelFallo(
    acciones(NUNCA_ENVIA, async (...args) => {
      recibidos.push(args);
      return conError;
    }),
  );
  assert.deepEqual(await envuelta.anteriores(CHAT, CURSOR, 30), { items: [], nextCursor: CURSOR, error: AVISO_ANTERIORES });
  assert.deepEqual(recibidos, [[CHAT, CURSOR, 30]]);

  const pagina: ResultadoAnteriores = { items: [], nextCursor: null };
  const buena = sinTextoDelFallo(acciones(NUNCA_ENVIA, async () => pagina));
  assert.equal(await buena.anteriores(CHAT, CURSOR), pagina);
});
