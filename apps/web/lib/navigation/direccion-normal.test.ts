/**
 * /termino%73 es la misma direccion que /terminos, escrita con una letra codificada: se manda a
 * la de siempre. Se prueba la regla sola y en proxy.ts, que es quien la aplica.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { cargarReal } from "../pruebas/cargar-real";
import { correElProxy } from "../pruebas/matcher-de-proxy";
import { direccionNormal } from "./direccion-normal";

test("una letra, un numero o un guion codificados se mandan a la direccion de siempre, una sola vez", () => {
  for (const [ruta, normal] of [
    ["/termino%73", "/terminos"],
    ["/%74%65rminos", "/terminos"],
    ["/comida/pan%2Ddulce%2d%32", "/comida/pan-dulce-2"],
    ["/a%2Eb%5Fc%7Ed", "/a.b_c~d"],
    // Lo que de verdad va codificado se queda como estaba: un acento, un espacio o una barra.
    ["/caf%C3%A9%73", "/caf%C3%A9s"],
    ["/comida/a%2Fb%20%63", "/comida/a%2Fb%20c"],
    // Un % codificado no se vuelve a leer: saldria otra direccion.
    ["/%2573%73", "/%2573s"],
  ] as const) {
    assert.equal(direccionNormal(ruta), normal, ruta);
    assert.equal(direccionNormal(normal), null, `${normal} volveria a mandar`);
  }
});

test("lo que ya esta bien, lo mal escrito y lo que no es una pagina se quedan como llegan", () => {
  for (const ruta of [
    "/", "/terminos", "/comida/pan-dulce", "/caf%C3%A9", "/%2573", "/comida/a%2Fb",
    "/termino%73%", "/termino%73%zz", "/%2%35",
    "/api/health%73", "/%61pi/health", "/ap%69", "/_next/static/%73.js", "/%5Fnext/static/s.js", "/auth/callback%2Dserver", "/%61uth",
  ]) assert.equal(direccionNormal(ruta), null, ruta);
  // Las que se le parecen si son paginas.
  assert.equal(direccionNormal("/apicultur%61"), "/apicultura");
});

test("nunca manda fuera del sitio", () => {
  for (const ruta of ["//otro.invalid/%73", "/%73//otro.invalid", "/\\otro.invalid/%73"]) assert.equal(direccionNormal(ruta), null, ruta);
  // Una barra codificada no abre un segmento: /%2Fotro.invalid sigue siendo una ruta de este sitio.
  assert.equal(direccionNormal("/%2Fotro.invali%64"), "/%2Fotro.invalid");
});

const SESION = NextResponse.next();

async function abrir(ruta: string, method = "GET"): Promise<Response> {
  const { proxy } = await cargarReal<{ proxy(request: NextRequest): Promise<Response> }>("proxy.ts", {
    stubs: { "@/lib/supabase/middleware": { updateSession: async () => SESION } },
  });
  return proxy(new NextRequest(`https://sintetico.invalid${ruta}`, { method }));
}

test("el proxy manda con 308 al mismo sitio y conserva lo que va despues de «?»", async () => {
  assert.equal(correElProxy("/termino%73"), true, "el matcher no la deja llegar al proxy");
  for (const method of ["GET", "HEAD"]) {
    const respuesta = await abrir("/termino%73?volver=%2Fperfil&letra=%73&a=1", method);
    assert.equal(respuesta.status, 308, method);
    assert.equal(respuesta.headers.get("location"), "https://sintetico.invalid/terminos?volver=%2Fperfil&letra=%73&a=1");
  }
});

test("el proxy no manda a ningun lado lo que ya esta bien ni un envio", async () => {
  assert.equal(await abrir("/terminos?letra=%73"), SESION);
  assert.equal(await abrir("/termino%73", "POST"), SESION, "un envio perderia lo que lleva");
});
