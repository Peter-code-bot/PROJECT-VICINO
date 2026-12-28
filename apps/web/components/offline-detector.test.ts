/**
 * El aviso «Sin conexión»: no tapa lo que se hace, no recarga y se quita solo. Que hay o no hay red lo
 * decide que VICINO conteste, no lo que digan el navegador o el teléfono.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./offline-detector");
const asentar = async () => {
  for (let n = 0; n < 8; n++) await new Promise((listo) => setImmediate(listo));
};

/** `red`: si VICINO contesta. `dice`: lo que cree el navegador. `telefono`: lo que cree el teléfono; sin él, es la web. */
async function abrir({ red = true, dice = red, readyState = "complete", telefono }: { red?: boolean; dice?: boolean; readyState?: string; telefono?: boolean } = {}) {
  const mundo = { red, telefono };
  const oyentes = new Map<string, () => void>();
  const pedidos: Array<{ url: string; method?: string }> = [];
  const recargas = espia<[]>();
  const repasos: Array<() => void> = [];
  const alCambiarElTelefono: Array<(estado: object) => void> = [];
  const documento = { readyState, visibilityState: "visible" };
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const { OfflineDetector } = await cargarReal<Modulo>("components/offline-detector.tsx", {
    globales: {
      navigator: { onLine: dice },
      document: documento,
      window: {
        location: { reload: recargas },
        addEventListener: (evento: string, cb: () => void) => { oyentes.set(evento, cb); },
        removeEventListener: (evento: string) => { oyentes.delete(evento); },
      },
      fetch: async (url: string, { method }: { method?: string } = {}) => {
        pedidos.push({ url, method });
        if (!mundo.red) throw new TypeError("Failed to fetch");
        return {};
      },
      setInterval: (cb: () => void) => { repasos.push(cb); return repasos.length; },
      clearInterval: () => { repasos.length = 0; },
    },
    stubs: {
      react,
      "@capacitor/core": { Capacitor: { isNativePlatform: () => telefono !== undefined } },
      "@capacitor/network": {
        Network: {
          getStatus: async () => ({ connected: mundo.telefono }),
          addListener: async (_evento: string, cb: (estado: object) => void) => { alCambiarElTelefono.push(cb); return { remove: () => {} }; },
        },
      },
    },
  });
  const pantalla = pintor.montar(OfflineDetector, undefined as never);
  const vuelta = async () => { pantalla.arbol(); correr(); await asentar(); pantalla.arbol(); correr(); };
  await vuelta();
  return {
    mundo, documento, pedidos,
    recargas: recargas.llamadas,
    dice: () => textoDe(pantalla.arbol()),
    tapaTodo: () => buscarElementos(pantalla.arbol(), "div").some((d) => /(^| )inset-0( |$)/.test(String(d.props?.className))),
    arbol: pantalla.arbol,
    avisa: async (evento: "online" | "offline") => { oyentes.get(evento)?.(); await vuelta(); },
    avisaElTelefono: async (connected: boolean) => { mundo.telefono = connected; for (const cb of alCambiarElTelefono) cb({ connected }); await vuelta(); },
    pasaUnRato: async () => { for (const repaso of [...repasos]) repaso(); await vuelta(); },
    reintentar: async () => { await pantalla.tocar("Reintentar"); await vuelta(); },
  };
}

test("al irse la red lo avisa sin tapar la pantalla, y al volver se quita solo y sin recargar", async () => {
  const app = await abrir();
  assert.equal(app.dice(), "");
  app.mundo.red = false;
  await app.avisa("offline");
  assert.equal(app.dice(), "Sin conexiónReintentar");
  assert.equal(app.tapaTodo(), false);
  app.mundo.red = true;
  await app.avisa("online");
  assert.equal(app.dice(), "");
  assert.deepEqual(app.recargas, []);
});

test("«Reintentar» comprueba la conexión sin recargar: sin red lo dice, con red quita el aviso", async () => {
  const app = await abrir({ red: false });
  await app.reintentar();
  assert.equal(app.dice(), "Sigues sin conexiónReintentar");
  app.mundo.red = true;
  await app.reintentar();
  assert.equal(app.dice(), "");
  assert.deepEqual(app.recargas, []);
  // Un GET lo podría contestar lo guardado en el teléfono.
  assert.ok(app.pedidos.length > 0 && app.pedidos.every(({ url, method }) => url === "/manifest.json" && method === "HEAD"));
});

test("si el navegador o el teléfono dicen que no hay red y VICINO contesta, no se avisa nada", async () => {
  const app = await abrir({ red: true, dice: false, telefono: false });
  assert.equal(app.dice(), "");
  await app.avisa("offline");
  await app.avisaElTelefono(false);
  assert.equal(app.dice(), "");
});

test("si la red vuelve y nadie lo dice, el aviso se quita solo al rato", async () => {
  const app = await abrir({ red: false });
  await app.pasaUnRato();
  assert.equal(app.dice(), "Sin conexiónReintentar");
  app.mundo.red = true;
  await app.pasaUnRato();
  assert.equal(app.dice(), "");
});

test("en la app, el aviso del teléfono también cuenta", async () => {
  const app = await abrir({ dice: true, telefono: true });
  app.mundo.red = false;
  await app.avisaElTelefono(false);
  assert.equal(app.dice(), "Sin conexiónReintentar");
});

test("con la página a medio llegar se ve la pantalla completa, y se recarga solo cuando ya hay red", async () => {
  const app = await abrir({ readyState: "loading" });
  app.mundo.red = false;
  await app.avisa("offline");
  assert.equal(app.tapaTodo(), true);
  app.documento.readyState = "complete";
  await app.reintentar();
  assert.deepEqual(app.recargas, []);
  assert.equal(app.tapaTodo(), true);
  app.mundo.red = true;
  await app.reintentar();
  assert.equal(app.recargas.length, 1);
});

test("tocar el aviso no cuenta como tocar fuera de la hoja abierta, ni le quita el cursor a la caja", async () => {
  const app = await abrir({ red: false });
  const oyentes = new Map<string, (evento: object) => void>();
  const [aviso] = buscarPorProp(app.arbol(), "role", "status");
  (aviso?.ref as (nodo: object) => void)({ addEventListener: (evento: string, cb: (e: object) => void) => oyentes.set(evento, cb) });
  const hecho: string[] = [];
  for (const evento of ["pointerdown", "mousedown"]) {
    oyentes.get(evento)?.({ stopPropagation: () => hecho.push(`${evento} no sale`), preventDefault: () => hecho.push(`${evento} no enfoca`) });
  }
  assert.deepEqual(hecho, ["pointerdown no sale", "mousedown no sale", "mousedown no enfoca"]);
});
