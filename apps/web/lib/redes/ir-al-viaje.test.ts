/**
 * Cómo se abre la página donde se da el permiso: en la web se va a ella; en la app se
 * abre en el navegador del teléfono, y se avisa cuando se cierra. Capacitor es un doble.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const DESTINO = "https://conectar.vicinomarket.com/conectar/instagram#boleto=un-boleto";
const turno = () => new Promise<void>((seguir) => setImmediate(seguir));

async function montar({ esApp, noAbre = false }: { esApp: boolean; noAbre?: boolean }) {
  const idas: string[] = [];
  const abiertos: Array<Record<string, unknown>> = [];
  const alMostrarse = new Set<() => void>();
  const alCerrar = new Set<() => void>();
  const modulo = await cargarReal<typeof import("./ir-al-viaje")>("lib/redes/ir-al-viaje.ts", {
    globales: {
      window: {
        location: { assign: (url: string) => { idas.push(url); } },
        addEventListener: (evento: string, oyente: () => void, opciones?: { once?: boolean }) => {
          assert.deepEqual([evento, opciones], ["pageshow", { once: true }]);
          alMostrarse.add(oyente);
        },
      },
    },
    stubs: {
      "@capacitor/core": { Capacitor: { isNativePlatform: () => esApp } },
      "@capacitor/browser": {
        Browser: {
          open: async (opciones: Record<string, unknown>) => {
            if (noAbre) throw new Error("Unable to display URL");
            abiertos.push(opciones);
          },
          addListener: async (evento: string, oyente: () => void) => {
            assert.equal(evento, "browserFinished");
            alCerrar.add(oyente);
            return { remove: async () => { alCerrar.delete(oyente); } };
          },
        },
      },
    },
  });
  return { ...modulo, idas, abiertos, alMostrarse, alCerrar };
}

test("en la web se va a la página, y solo termina si la persona regresa con Atrás", async () => {
  const web = await montar({ esApp: false });
  let termino = false;
  const viaje = web.irAlViaje(DESTINO).then(() => { termino = true; });
  await turno();
  assert.deepEqual([web.idas, web.abiertos], [[DESTINO], []]);
  assert.equal(termino, false, "mientras la página se va, la fila sigue ocupada");

  for (const mostrar of web.alMostrarse) mostrar();
  await viaje;
  assert.equal(termino, true);
});

test("en la app se abre encima, en el navegador del teléfono, y termina en cuanto abrió", async () => {
  const app = await montar({ esApp: true });
  await app.irAlViaje(DESTINO);
  assert.deepEqual(app.abiertos, [{ url: DESTINO, presentationStyle: "popover" }]);
  assert.deepEqual(app.idas, []);
});

test("si el teléfono no lo puede abrir, falla para que la fila lo diga", async () => {
  const app = await montar({ esApp: true, noAbre: true });
  await assert.rejects(app.irAlViaje(DESTINO));
});

test("en la app avisa cada vez que se cierra ese navegador, hasta que se deja de escuchar", async () => {
  const app = await montar({ esApp: true });
  let cierres = 0;
  const dejar = app.alCerrarElNavegador(() => { cierres += 1; });
  await turno();
  for (const cerrar of [...app.alCerrar, ...app.alCerrar]) cerrar();
  assert.equal(cierres, 2);
  dejar();
  await turno();
  assert.equal(app.alCerrar.size, 0);
});

test("en la web no hay navegador que se cierre: no se escucha nada", async () => {
  const web = await montar({ esApp: false });
  const dejar = web.alCerrarElNavegador(() => assert.fail("no tocaba"));
  await turno();
  assert.equal(web.alCerrar.size, 0);
  dejar();
});
