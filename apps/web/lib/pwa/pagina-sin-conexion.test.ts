/**
 * La página que sale cuando no hay red pregunta sola si VICINO ya contesta. Antes dependía del evento «online», que con
 * poca señal no llega: el teléfono nunca deja de creerse conectado.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { WEB } from "../pruebas/cargar-real";

const SEGUNDO = 1_000;
const DICE = "No pudimos abrir VICINO.";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
afterEach(() => mock.timers.reset());

/** El script de la página, con el DOM que toca. `guardado` es el sessionStorage de esa pestaña. */
function abrir(guardado = new Map<string, string>(), { cuelga = false } = {}) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(path.join(WEB, "public/offline.html"), "utf8"))?.[1];
  assert.ok(script, "la página no trae su script");
  const oyentes = new Map<string, () => void>();
  const oir = { addEventListener: (evento: string, oyente: () => void) => void oyentes.set(evento, oyente) };
  const boton = { disabled: false, ...oir };
  const mensaje = { textContent: DICE };
  const documento = { visibilityState: "visible", getElementById: (id: string) => (id === "reintentar" ? boton : mensaje) };
  const estado = { hayRed: false, preguntas: [] as string[], cortadas: 0, recargas: 0 };
  const location = { pathname: "/buscar", reload: () => { estado.recargas += 1; }, replace: () => assert.fail("no es la portada") };
  const fetch = (ruta: string, { method, signal }: { method: string; signal: AbortSignal }) => {
    estado.preguntas.push(`${method} ${ruta}`);
    if (cuelga) return new Promise((_, cortar) => signal.addEventListener("abort", () => { estado.cortadas += 1; cortar(signal.reason); }));
    return estado.hayRed ? Promise.resolve({}) : Promise.reject(new TypeError("Failed to fetch"));
  };
  const sessionStorage = {
    getItem: (clave: string) => guardado.get(clave) ?? null,
    setItem: (clave: string, valor: string) => void guardado.set(clave, valor),
    removeItem: (clave: string) => void guardado.delete(clave),
  };
  new Function("window", "document", "location", "fetch", "sessionStorage", script)({ location, ...oir }, documento, location, fetch, sessionStorage);
  return {
    estado, documento, boton, mensaje,
    tocar: (evento: string) => oyentes.get(evento)?.(),
    pasan: async (segundos: number) => {
      mock.timers.tick(segundos * SEGUNDO);
      await new Promise(setImmediate);
    },
  };
}

test("pregunta a los 4, 10, 20 y luego cada 30 segundos, sin tocar la página, y recarga cuando le contestan", async () => {
  const { estado, mensaje, boton, pasan } = abrir();
  let hechas = 0;
  for (const pausa of [4, 10, 20, 30, 30]) {
    await pasan(pausa - 1);
    assert.equal(estado.preguntas.length, hechas, `antes de ${pausa} s`);
    await pasan(1);
    hechas += 1;
    assert.equal(estado.preguntas.length, hechas, `a los ${pausa} s`);
  }
  assert.deepEqual([estado.recargas, mensaje.textContent, boton.disabled], [0, DICE, false], "sin respuesta no parpadea");

  estado.hayRed = true;
  await pasan(30);
  assert.deepEqual([estado.recargas, mensaje.textContent], [1, "Conectando…"]);
  assert.deepEqual([...new Set(estado.preguntas)], ["HEAD /manifest.json"], "un GET lo contestaría el service worker sin red");
  await pasan(300);
  assert.equal(estado.recargas, 1, "la carga puede ser lenta: no se empieza otra encima");
});

test("si contesta pero la recarga vuelve a fallar, las pausas siguen creciendo", async () => {
  const pestana = new Map<string, string>();
  const primera = abrir(pestana);
  primera.estado.hayRed = true;
  await primera.pasan(4);
  assert.equal(primera.estado.recargas, 1);

  const segunda = abrir(pestana);
  await segunda.pasan(9);
  assert.equal(segunda.estado.preguntas.length, 0);
  await segunda.pasan(1);
  assert.equal(segunda.estado.preguntas.length, 1);

  const tercera = abrir(pestana);
  await tercera.pasan(4);
  assert.equal(tercera.estado.preguntas.length, 1, "la cuenta solo vale para la siguiente");
});

test("si la recarga sí abrió, un corte de más tarde empieza otra vez por la pausa corta", async () => {
  const pestana = new Map<string, string>();
  const manana = abrir(pestana);
  manana.estado.hayRed = true;
  await manana.pasan(4);
  assert.equal(manana.estado.recargas, 1);
  mock.timers.tick(3_600 * SEGUNDO);

  const tarde = abrir(pestana);
  await tarde.pasan(4);
  assert.equal(tarde.estado.preguntas.length, 1);
});

test("una pregunta que no contesta se corta y se vuelve a hacer; con la pantalla tapada no se pregunta", async () => {
  const colgada = abrir(new Map(), { cuelga: true });
  await colgada.pasan(4);
  await colgada.pasan(8);
  assert.equal(colgada.estado.cortadas, 1);
  await colgada.pasan(10);
  assert.equal(colgada.estado.preguntas.length, 2);

  const tapada = abrir();
  tapada.documento.visibilityState = "hidden";
  await tapada.pasan(4);
  await tapada.pasan(300);
  assert.equal(tapada.estado.preguntas.length, 0);
  tapada.documento.visibilityState = "visible";
  await tapada.pasan(4);
  assert.equal(tapada.estado.preguntas.length, 1);
});

test("el botón y el evento «online» siguen recargando, y ya no se pregunta encima", async () => {
  for (const evento of ["click", "online"]) {
    const { estado, tocar, pasan } = abrir();
    estado.hayRed = true;
    tocar(evento);
    await pasan(300);
    assert.deepEqual([estado.recargas, estado.preguntas.length], [1, 0], evento);
  }
});
