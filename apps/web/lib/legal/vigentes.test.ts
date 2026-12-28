/** Qué texto se enseña lo dice la base, con su reloj, y nunca uno que esta web no tenga. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../pruebas/supabase-falso";
import { cambioAnunciado, conTextosLegales } from "../pruebas/textos-legales";

type Vigentes = typeof import("./vigentes");
const WEB_CON_DOS = { terminos: ["7.1", "7.2"], aviso: ["8.4", "8.5"] };

async function montar(base: Partial<OpcionesSupabaseFalso>, versiones = WEB_CON_DOS) {
  const sentry = sentryEspia();
  const falso = crearSupabaseFalso({ usuario: null, ...base });
  const vigentes = await cargarReal<Vigentes>("lib/legal/vigentes.ts", {
    stubs: { ...conTextosLegales(versiones), "@sentry/nextjs": sentry },
  });
  return { ...falso, ...vigentes, sentry };
}

const filas = (documento: string, ...versiones: string[]): Fila[] => versiones.map((version) => ({ documento, version }));

test("la hora la pone la base: el filtro va como «now» y no con la fecha de este servidor", async () => {
  const { leerTextoVigente, cliente, peticiones } = await montar({ tablas: { legal_documents: filas("terminos", "7.2", "7.1") } });
  assert.equal((await leerTextoVigente(cliente, "terminos"))?.version, "7.2");
  const { searchParams } = new URL(peticiones[0]!.url);
  assert.equal(searchParams.get("documento"), "eq.terminos");
  assert.equal(searchParams.get("vigente_desde"), "lte.now");
  assert.equal(searchParams.get("order"), "vigente_desde.desc,publicado_en.desc");
});

test("si vale uno que esta web no tiene, sigue el último que sí y se avisa una sola vez", async () => {
  const { leerTextoVigente, cliente, sentry } = await montar({ tablas: { legal_documents: filas("aviso", "8.6", "8.5", "8.4") } });
  for (let vez = 0; vez < 3; vez++) assert.equal((await leerTextoVigente(cliente, "aviso"))?.version, "8.5");
  assert.equal(sentry.captureMessage.llamadas.length, 1);
  const [mensaje, contexto] = sentry.captureMessage.llamadas[0]!;
  assert.match(mensaje, /vigente/);
  assert.equal(contexto?.level, "error");
  assert.deepEqual(contexto?.fingerprint, ["texto-legal-que-falta", "vigente", "aviso", "8.6"]);
});

test("una versión vieja que la web ya no trae no es motivo de aviso", async () => {
  const { leerTextoVigente, cliente, sentry } = await montar({ tablas: { legal_documents: filas("terminos", "7.2", "0.9") } });
  assert.equal((await leerTextoVigente(cliente, "terminos"))?.version, "7.2");
  assert.deepEqual(sentry.captureMessage.llamadas, []);
});

test("si la base no contesta se dice, y quien necesita un texto recibe el que ya estaba publicado", async () => {
  const { leerTextoVigente, textoVigente, cliente, sentry } = await montar({
    errores: { legal_documents: { status: 500, body: { code: "57014", message: "se cortó" } } },
  });
  assert.equal(await leerTextoVigente(cliente, "terminos"), null);
  assert.equal(sentry.captureException.llamadas.length, 1);
  assert.equal((await textoVigente(cliente, "terminos")).version, "7.1");
});

test("el texto que viene es el primero anunciado que esta web tiene, con su fecha", async () => {
  const { textoAnunciado, cliente } = await montar({
    rpc: {
      avisos_legales_pendientes: () => ({
        status: 200,
        body: [
          cambioAnunciado("aviso", "8.5", "2030-01-26T06:00:00+00:00"),
          cambioAnunciado("terminos", "7.2", "2030-02-10T06:00:00+00:00"),
          cambioAnunciado("terminos", "7.3", "2030-04-10T06:00:00+00:00"),
        ],
      }),
    },
  }, { terminos: ["7.1", "7.2", "7.3"], aviso: ["8.4"] });
  const terminos = await textoAnunciado(cliente, "terminos");
  assert.equal(terminos?.texto.version, "7.2");
  assert.equal(terminos?.vigenteDesde, "2030-02-10T06:00:00+00:00");
  assert.equal((await textoAnunciado(cliente, "terminos", "7.3"))?.vigenteDesde, "2030-04-10T06:00:00+00:00");
  assert.equal(await textoAnunciado(cliente, "terminos", "7.1"), null, "el que ya vale no es el que viene");
  assert.equal(await textoAnunciado(cliente, "aviso"), null, "esta web no lo tiene");
});

test("sin cambios anunciados, o si la base no contesta, no hay texto que viene", async () => {
  const sin = await montar({ rpc: { avisos_legales_pendientes: () => ({ status: 200, body: [] }) } });
  assert.equal(await sin.textoAnunciado(sin.cliente, "terminos"), null);
  const caida = await montar({ rpc: { avisos_legales_pendientes: () => ({ status: 500, body: { message: "se cortó" } }) } });
  assert.equal(await caida.textoAnunciado(caida.cliente, "terminos"), null);
  assert.equal(caida.sentry.captureException.llamadas.length, 1);
});
