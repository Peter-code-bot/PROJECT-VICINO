/**
 * El comprobante con el que se regresa de Meta: se lee una vez, sale de la barra y no
 * queda guardado en ningún lado del navegador.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { REGRESO_A_LA_APP, sinComprobante } from "./comprobante";
import { paginaDeFinal } from "./paginas-del-viaje";

const VICINO = "https://vicinomarket.com";
const PASE = `${"Ab-_9".repeat(8)}xyz`;
const OTRO = `${"Zy_-0".repeat(8)}abc`;

/** El enlace de «Volver a VICINO», tomado de la página de verdad. */
function enlaceDeVuelta(superficie: "web" | "app", comprobante = PASE): string {
  const html = paginaDeFinal({
    final: {
      red: "instagram", superficie, tienda: "Panadería Ana", usuario: "panaderia-ana", desde: "2026-03-01T18:00:00Z",
      como: { que: "por_confirmar", comprobante, cuentas: ["@panaderia.ana"], cuantas: 1 },
    },
    clave: "0123abcd",
    vicino: VICINO,
  });
  const enlace = /<a class="boton" href="([^"]+)">Volver a VICINO<\/a>/.exec(html)?.[1];
  assert.ok(enlace, "la página no trae a dónde volver");
  return enlace;
}

interface Barra { pathname: string; search: string; hash: string; href: string }

/**
 * Una pestaña con lo que hace el router de Next: en cada cambio suyo escribe en la barra
 * la dirección que recuerda, y solo se entera de una escritura ajena después de montarse.
 */
async function pestana(direccion: string) {
  let aqui = new URL(direccion);
  let queRecuerdaNext = aqui.href;
  let nextEscucha = false;
  let turnos: Array<() => void> = [];
  const escrituras: string[] = [];
  const oyentes = new Set<(evento: { newURL: string }) => void>();
  const location: Barra = {
    get pathname() { return aqui.pathname; },
    get search() { return aqui.search; },
    get hash() { return aqui.hash; },
    get href() { return aqui.href; },
  };
  const { escucharComprobantes } = await cargarReal<typeof import("./comprobante")>("lib/redes/comprobante.ts", {
    globales: {
      location,
      window: {
        addEventListener: (evento: string, oyente: (evento: { newURL: string }) => void) => { if (evento === "hashchange") oyentes.add(oyente); },
        removeEventListener: (_evento: string, oyente: (evento: { newURL: string }) => void) => { oyentes.delete(oyente); },
      },
      history: {
        replaceState: (estado: unknown, _titulo: string, url: string) => {
          assert.equal(estado, null, "con un estado propio, Next no se entera del cambio");
          escrituras.push(url);
          aqui = new URL(url, aqui);
          if (nextEscucha) queRecuerdaNext = aqui.href;
        },
      },
      setTimeout: (hacer: () => void) => { turnos = [...turnos, hacer]; return turnos.length; },
      clearTimeout: (numero: number) => { turnos = turnos.map((hacer, i) => (i === numero - 1 ? () => {} : hacer)); },
    },
  });
  const pintarNext = () => { aqui = new URL(queRecuerdaNext); };
  return {
    escucharComprobantes, escrituras, pintarNext,
    barra: () => aqui.pathname + aqui.search + aqui.hash,
    /** Terminan de montarse el router y la pantalla, y corre lo que dejaron para el turno siguiente. */
    montar: () => {
      nextEscucha = true;
      const pendientes = turnos;
      turnos = [];
      for (const hacer of pendientes) hacer();
      pintarNext();
    },
    /** La app recibe el enlace con la pantalla abierta: solo cambia el fragmento. */
    llega: (fragmento: string, { nextYaEscribio = false } = {}) => {
      aqui = new URL(fragmento, aqui);
      const newURL = aqui.href;
      if (nextYaEscribio) pintarNext();
      for (const oyente of oyentes) oyente({ newURL });
    },
    escuchando: () => oyentes.size,
  };
}

test("al cargar la página se entrega una vez y sale de la barra, también cuando Next vuelve a escribirla", async () => {
  const regreso = new URL(enlaceDeVuelta("web"));
  assert.equal(regreso.origin + regreso.pathname + regreso.search, `${VICINO}/vender/redes`);
  const pagina = await pestana(`${regreso.origin}/vender/redes?desde=meta${regreso.hash}`);
  const llegaron: string[] = [];
  pagina.escucharComprobantes((comprobante) => llegaron.push(comprobante));
  // Next todavía no escucha: si se escribiera ya, su siguiente pintada lo regresaría a la barra.
  assert.deepEqual(pagina.escrituras, []);

  pagina.montar();
  assert.deepEqual(llegaron, [PASE]);
  assert.equal(pagina.barra(), "/vender/redes?desde=meta");
  pagina.pintarNext();
  assert.equal(pagina.barra(), "/vender/redes?desde=meta");
});

test("con la app abierta en esa pantalla llega sin recargar, y se lee aunque Next ya haya escrito la barra", async () => {
  const deLaApp = enlaceDeVuelta("app");
  assert.ok(deLaApp.startsWith(`${REGRESO_A_LA_APP}#`), deLaApp);
  for (const nextYaEscribio of [false, true]) {
    const pagina = await pestana(`${VICINO}/vender/redes`);
    const llegaron: string[] = [];
    pagina.escucharComprobantes((comprobante) => llegaron.push(comprobante));
    pagina.montar();
    assert.deepEqual([llegaron, pagina.escrituras], [[], []], "sin comprobante no se toca nada");

    pagina.llega(new URL(deLaApp).hash, { nextYaEscribio });
    pagina.llega(`#conexion=${OTRO}`, { nextYaEscribio });
    assert.deepEqual(llegaron, [PASE, OTRO], "otro viaje trae otro");
    pagina.pintarNext();
    assert.equal(pagina.barra(), "/vender/redes");
  }
});

test("uno vacío sale de la barra y no se entrega; otro fragmento se queda como está", async () => {
  const pagina = await pestana(`${VICINO}/vender/redes#conexion=`);
  const llegaron: string[] = [];
  pagina.escucharComprobantes((comprobante) => llegaron.push(comprobante));
  pagina.montar();
  assert.equal(pagina.barra(), "/vender/redes");
  pagina.llega("#whatsapp");
  assert.equal(pagina.barra(), "/vender/redes#whatsapp");
  assert.deepEqual(llegaron, []);
});

test("al quitarse la pantalla deja de escuchar, también si no alcanzó a leer la barra", async () => {
  const pagina = await pestana(`${VICINO}/vender/redes#conexion=${PASE}`);
  const llegaron: string[] = [];
  const dejar = pagina.escucharComprobantes((comprobante) => llegaron.push(comprobante));
  dejar();
  pagina.montar();
  pagina.llega(`#conexion=${OTRO}`);
  assert.deepEqual(llegaron, []);
  assert.equal(pagina.escuchando(), 0);
});

test("quien guarda una dirección la guarda sin el comprobante, y las demás como venían", () => {
  assert.equal(sinComprobante(enlaceDeVuelta("app")), REGRESO_A_LA_APP);
  assert.equal(sinComprobante(enlaceDeVuelta("web")), `${VICINO}/vender/redes`);
  assert.equal(sinComprobante(`/vender/redes?desde=meta#otra=1&conexion=${PASE}`), "/vender/redes?desde=meta");
  assert.equal(sinComprobante("/vender/redes#conexion="), "/vender/redes");
  for (const igual of ["/", "/vender/redes", "/ayuda?conexion=1", "/ayuda#conexiones=2", "/terminos#pagos", "vicino://app/chat/1", ""]) {
    assert.equal(sinComprobante(igual), igual);
  }
});
