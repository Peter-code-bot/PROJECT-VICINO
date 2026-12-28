// La prueba de carga (scripts/carga/) no corre contra produccion y se queda abajo del tope del sitio.
// No usa k6 ni la red: carga el guion de verdad con un k6 fingido.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { comprobarProyecto, mismaCasa, origenPermitido, PROYECTO_DE_PRODUCCION } from "./carga/destino.mjs";
import { PROD_REF } from "./staging/lib.mjs";

const PRUEBAS = "abcdefghijklmnopqrst";
const LOCAL = "http://localhost:3100";
const portadaDe = (origen) => `<!DOCTYPE html><html><head><link rel="preconnect" href="${origen}" crossorigin="anonymous"/></head></html>`;

test("solo acepta un origen que no sea vicinomarket.com", () => {
  assert.equal(origenPermitido(`${LOCAL}/`), LOCAL);
  assert.equal(origenPermitido(" https://Vista-Previa.vercel.app "), "https://vista-previa.vercel.app");
  for (const no of [
    "https://vicinomarket.com", "https://VICINOMARKET.com/", "https://vicinomarket.com.", "https://www.vicinomarket.com",
    "https://conectar.vicinomarket.com:443", "http://vicinomarket.com",
  ]) assert.throws(() => origenPermitido(no), /es produccion/, no);
  for (const no of [
    undefined, "", "vicinomarket.com", "https://localhost@vicinomarket.com", "https://otro.com/ruta", "https://otro.com?x=1",
    "http://otro.com", "ftp://otro.com",
  ]) assert.throws(() => origenPermitido(no), Error, String(no));
});

test("solo sigue si la portada dice que usa otra base", () => {
  assert.equal(PROYECTO_DE_PRODUCCION, PROD_REF);
  const pruebas = portadaDe(`https://${PRUEBAS}.supabase.co`);
  assert.equal(comprobarProyecto(pruebas), `https://${PRUEBAS}.supabase.co`);
  assert.equal(comprobarProyecto(portadaDe("http://127.0.0.1:54321")), "http://127.0.0.1:54321");
  assert.throws(() => comprobarProyecto(portadaDe(`https://${PROD_REF}.supabase.co`)), /proyecto de produccion/);
  assert.throws(() => comprobarProyecto(`${pruebas}<img src="https://${PROD_REF}.supabase.co/a.jpg">`), /proyecto de produccion/);
  for (const nada of ["", undefined, "<html></html>", portadaDe("https://otro.com"), `<p>https://${PRUEBAS}.supabase.co</p>`]) {
    assert.throws(() => comprobarProyecto(nada), /no dice/);
  }
  // De ahi se lee: el layout raiz pinta ese enlace.
  const layout = readFileSync(new URL("../apps/web/app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /rel="preconnect"\s+href=\{origenSupabase\}/);
});

test("una redireccion a otro sitio no se sigue", () => {
  const casa = "https://pruebas.example";
  assert.equal(mismaCasa(casa, "/login?next=%2Fbuscar"), `${casa}/login?next=%2Fbuscar`);
  assert.equal(mismaCasa(casa, `${casa}/x`), `${casa}/x`);
  for (const fuera of ["https://vicinomarket.com/", "//vicinomarket.com", "/\\vicinomarket.com", `${casa}.vicinomarket.com/`, undefined]) {
    assert.equal(mismaCasa(casa, fuera), null, String(fuera));
  }
});

// El guion, con un k6 de mentira.
const visto = (globalThis.__k6 = { pedidas: [], checks: [], frenadas: 0, contesta: null });
const FALSO = {
  k6: "export const check=(r,c)=>{for(const[n,f]of Object.entries(c))globalThis.__k6.checks.push([n,f(r)]);return true;};",
  "k6/http": "export default{get(url,o){globalThis.__k6.pedidas.push({url,o});return globalThis.__k6.contesta(url);}};",
  "k6/execution": "export default{test:{abort(m){throw new Error('abortada: '+m);}}};",
  "k6/metrics": "export class Counter{add(n){globalThis.__k6.frenadas+=n;}}",
};
registerHooks({
  resolve: (id, contexto, sigue) =>
    FALSO[id] ? { url: `data:text/javascript,${encodeURIComponent(FALSO[id])}`, shortCircuit: true } : sigue(id, contexto),
  load: (url, contexto, sigue) => sigue(url, url.includes("/carga/paginas-publicas.js") ? { ...contexto, format: "module" } : contexto),
});
let vez = 0;
const guion = (env) => {
  globalThis.__ENV = env;
  Object.assign(visto, { pedidas: [], checks: [], frenadas: 0 });
  return import(`./carga/paginas-publicas.js?vez=${++vez}`);
};
const pagina = (body = "<html></html>") => ({ status: 200, headers: {}, body });
const manda = (Location) => ({ status: 307, headers: { Location }, body: "" });

test("contra vicinomarket.com el guion ni arranca; con la base de produccion se para con una sola peticion", async () => {
  visto.contesta = () => assert.fail("no debia pedir nada");
  await assert.rejects(guion({ BASE: "https://vicinomarket.com" }), /es produccion/);
  await assert.rejects(guion({}), /Falta BASE/);
  await assert.rejects(guion({ BASE: LOCAL, FICHA: "https://vicinomarket.com/a" }), /FICHA/);
  const { setup } = await guion({ BASE: "https://algo.vercel.app" });
  for (const [respuesta, porque] of [
    [pagina(portadaDe(`https://${PROD_REF}.supabase.co`)), /abortada: .*proyecto de produccion/],
    [pagina(), /abortada: .*no dice/],
    [manda("https://vicinomarket.com/"), /abortada: .*307/],
  ]) {
    visto.pedidas = [];
    visto.contesta = () => respuesta;
    assert.throws(() => setup(), porque);
    assert.equal(visto.pedidas.length, 1);
    assert.equal(visto.pedidas[0].o.redirects, 0);
  }
});

test("abre las cuatro paginas, sigue su redireccion y no pasa del tope por conexion", async () => {
  const modulo = await guion({ BASE: LOCAL });
  const sitio = {
    "/": pagina(portadaDe("http://127.0.0.1:54321")),
    "/buscar?q=pan": manda("/login?next=%2Fbuscar%3Fq%3Dpan"),
    "/login?next=%2Fbuscar%3Fq%3Dpan": pagina(),
    "/comunidades": manda("/?feed=comunidades"),
    "/?feed=comunidades": pagina(),
    "/comida/prueba-de-carga": manda(`${LOCAL}/login?next=%2Fcomida%2Fprueba-de-carga`),
    "/login?next=%2Fcomida%2Fprueba-de-carga": pagina(),
  };
  visto.contesta = (url) => sitio[url.replace(LOCAL, "")] ?? assert.fail(url);
  modulo.setup();
  // Lo que cuenta apps/web/lib/pagina-con-limite.ts en el mismo cubo.
  const cuentaEnElTope = ({ url }) => /^\/(?:buscar|comunidades)?(?:\?|$)/.test(url.replace(LOCAL, ""));
  const { scenarios } = modulo.options;
  assert.deepEqual(Object.keys(scenarios), ["portada", "buscar", "comunidades", "ficha"]);
  let porMinuto = 0;
  for (const escenario of Object.values(scenarios)) {
    visto.pedidas = [];
    modulo[escenario.exec]();
    assert.equal(escenario.timeUnit, "1m");
    porMinuto += Math.max(...escenario.stages.map((tramo) => tramo.target)) * visto.pedidas.filter(cuentaEnElTope).length;
  }
  assert.equal(visto.checks.length, 4);
  assert.deepEqual(visto.checks.filter(([, bien]) => !bien), []);
  assert.ok(porMinuto > 0 && porMinuto <= 240, `${porMinuto} por minuto, con un tope de 300`);

  visto.checks = [];
  visto.contesta = () => ({ status: 429, headers: {}, body: "" });
  modulo.portada();
  assert.deepEqual(visto.checks, [["portada: abre donde debe", false]]);
  assert.equal(visto.frenadas, 1);

  // Si manda a otro sitio cuenta como fallo, y ahi no se pide nada.
  Object.assign(visto, { checks: [], pedidas: [], contesta: () => manda("https://vicinomarket.com/login") });
  modulo.buscar();
  assert.deepEqual(visto.checks, [["buscar: abre donde debe", false]]);
  assert.equal(visto.pedidas.length, 1);
});
