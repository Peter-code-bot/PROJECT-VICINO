import assert from "node:assert/strict";
import test from "node:test";
import { abrirAlta, urlDeAltaValida } from "./alta";

const URL_ALTA = "https://connect.stripe.com/setup/e/acct_sintetica/sintetico";

function dependencias(esNativo: boolean, opciones: { fallaAlAbrir?: boolean } = {}) {
  const registro = { abiertas: [] as string[], navegaciones: [] as string[], vueltas: 0, oyentes: 0, quitados: 0 };
  let oyente: (() => void) | null = null;
  return {
    registro,
    cerrarNavegador: () => oyente?.(),
    d: {
      esNativo,
      abrirNavegador: async (u: string) => {
        if (opciones.fallaAlAbrir) throw new Error("sin navegador");
        registro.abiertas.push(u);
      },
      alCerrarNavegador: async (cb: () => void) => {
        registro.oyentes++;
        oyente = cb;
        return () => {
          registro.quitados++;
          oyente = null;
        };
      },
      irA: (u: string) => {
        registro.navegaciones.push(u);
      },
      alVolver: () => {
        registro.vueltas++;
      },
    },
  };
}

test("alta: nativo abre el navegador y, al cerrarse, pide el estado una vez y quita el oyente", async () => {
  const { d, registro, cerrarNavegador } = dependencias(true);
  await abrirAlta(URL_ALTA, d);
  assert.deepEqual(registro.abiertas, [URL_ALTA]);
  assert.deepEqual(registro.navegaciones, []);
  assert.equal(registro.oyentes, 1);
  assert.equal(registro.vueltas, 0, "todavia no se cierra");
  cerrarNavegador();
  assert.equal(registro.vueltas, 1);
  assert.equal(registro.quitados, 1);
  cerrarNavegador();
  assert.equal(registro.vueltas, 1, "un segundo cierre no vuelve a pedir el estado");
});

test("alta: web navega a la url y no registra oyente", async () => {
  const { d, registro } = dependencias(false);
  await abrirAlta(URL_ALTA, d);
  assert.deepEqual(registro.navegaciones, [URL_ALTA]);
  assert.deepEqual(registro.abiertas, []);
  assert.equal(registro.oyentes, 0);
  assert.equal(registro.vueltas, 0);
});

test("alta: si el navegador no abre, se quita el oyente y el error sube", async () => {
  const { d, registro } = dependencias(true, { fallaAlAbrir: true });
  await assert.rejects(abrirAlta(URL_ALTA, d), /sin navegador/);
  assert.equal(registro.oyentes, 1);
  assert.equal(registro.quitados, 1);
  assert.equal(registro.vueltas, 0);
});

test("alta: solo se abre una url https", async () => {
  for (const mala of ["javascript:alert(1)", "http://connect.stripe.com/x", "data:text/html,x", "", "no es url"]) {
    assert.equal(urlDeAltaValida(mala), false, mala);
    const { d, registro } = dependencias(false);
    await assert.rejects(abrirAlta(mala, d), /url_de_alta_invalida/);
    assert.deepEqual(registro.navegaciones, []);
  }
  assert.equal(urlDeAltaValida(URL_ALTA), true);
});
