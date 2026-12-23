import { test } from "node:test";
import assert from "node:assert/strict";

import { cargarReal } from "../pruebas/cargar-real";
import { communityReturn, nextCommunityNavigation, type CommunityNavigation } from "./retorno-comunidad";

const C = "11111111-1111-4111-8111-111111111111";
const muro = `/comunidades/${C}`;
const eventos = `${muro}/eventos`;

function navegar(rutas: string[]): CommunityNavigation | null {
  let estado: CommunityNavigation | null = null;
  for (const ruta of rutas) estado = nextCommunityNavigation(estado, ruta, false);
  return estado;
}

test("muro -> eventos -> flecha de eventos: la flecha del muro vuelve al inicio, no a eventos", () => {
  const estado = navegar(["/", muro, eventos, muro]);
  assert.equal(estado?.community?.origin, "/");
  const regreso = communityReturn(estado, muro, C, false);
  assert.equal(regreso.href, "/");
  assert.equal(regreso.back, false);
});

test("varias vueltas muro/eventos no forman un bucle", () => {
  const estado = navegar(["/", muro, eventos, muro, eventos, muro, eventos, muro]);
  const regreso = communityReturn(estado, muro, C, false);
  assert.notEqual(regreso.href, eventos);
  assert.equal(regreso.href, "/");
});

test("se conserva el origen real de la visita (p. ej. la busqueda)", () => {
  const estado = navegar(["/buscar?q=pan", muro, eventos, muro]);
  assert.equal(communityReturn(estado, muro, C, false).href, "/buscar?q=pan");
});

test("comercios, una publicacion y administrar tambien heredan el origen", () => {
  for (const sub of ["/comercios", "/publicacion/22222222-2222-4222-8222-222222222222", "/administrar"]) {
    const estado = navegar(["/", muro, `${muro}${sub}`, muro]);
    assert.equal(communityReturn(estado, muro, C, false).href, "/", sub);
  }
});

test("un enlace directo a eventos y luego al muro regresa al inicio", () => {
  const estado = navegar([eventos, muro]);
  assert.equal(communityReturn(estado, muro, C, false).href, "/");
});

test("otra comunidad no hereda el origen de la anterior", () => {
  const D = "33333333-3333-4333-8333-333333333333";
  const estado = navegar(["/", muro, `/comunidades/${D}`]);
  assert.equal(estado?.community?.id, D);
  assert.equal(estado?.community?.origin, muro);
});

test("/comunidades/unirse no cuenta como comunidad", () => {
  const estado = navegar(["/comunidades/unirse/abc"]);
  assert.equal(estado?.community, null);
});

test("ir atras con la flecha del muro cuando la pagina anterior es el origen", () => {
  const estado = navegar(["/", muro]);
  const regreso = communityReturn(estado, muro, C, false);
  assert.equal(regreso.href, "/");
  assert.equal(regreso.back, true);
});

test("en el historial se apunta la direccion entera, menos el comprobante de una conexion", async () => {
  for (const [hash, apuntada] of [["#conexion=comprobante-de-prueba", "/vender/redes?desde=meta"], ["#fotos", "/vender/redes?desde=meta#fotos"]] as const) {
    let estado: Record<string, unknown> = { deNext: true };
    const { createCommunityNavigationObserver } = await cargarReal<typeof import("./retorno-comunidad")>("lib/navigation/retorno-comunidad.ts", {
      globales: {
        location: { pathname: "/vender/redes", search: "?desde=meta", hash },
        history: { get state() { return estado; }, replaceState: (nuevo: Record<string, unknown>) => { estado = nuevo; } },
        window: { addEventListener: () => {}, removeEventListener: () => {} },
      },
    });
    createCommunityNavigationObserver().observe();
    assert.equal((estado.vicinoCommunityNavigation as CommunityNavigation).path, apuntada);
    assert.equal(estado.deNext, true);
    assert.doesNotMatch(JSON.stringify(estado), /comprobante-de-prueba/);
  }
});
