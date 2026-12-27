/** «Mis solicitudes» vive en la dirección: se puede recargar, compartir con uno mismo y volver a ella desde una ficha. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { requiereSesion } from "../auth/acceso-invitado";
import { leerVista, MIS_SOLICITUDES, safeRequestReturn, vistaURL } from "./request-navigation";

const consulta = (direccion: string) => new URLSearchParams(direccion.split("?")[1]);

test("elegir «Mis solicitudes» deja la dirección en ella, y «Cerca de ti» la quita", () => {
  assert.equal(vistaURL("/", consulta("/?feed=solicitudes"), "mias"), MIS_SOLICITUDES);
  assert.equal(leerVista(consulta(MIS_SOLICITUDES)), "mias");
  assert.equal(vistaURL("/", consulta(MIS_SOLICITUDES), "cerca"), "/?feed=solicitudes");
  assert.equal(leerVista(consulta("/?feed=solicitudes")), "cerca");
});

test("no arrastra la categoría abierta ni lo que se estaba pidiendo, y respeta lo demás", () => {
  const abierta = consulta("/?feed=solicitudes&request_collection=1&request_cat=comida&pedir=pan&utm_source=x");
  assert.equal(vistaURL("/", abierta, "mias"), "/?feed=solicitudes&utm_source=x&tab=mias");
});

test("sin sesión esa dirección pide entrar; la lista de su zona, como siempre", () => {
  assert.equal(requiereSesion(MIS_SOLICITUDES), true);
  assert.equal(requiereSesion("/?feed=solicitudes"), false);
});

test("desde una ficha se vuelve a «Mis solicitudes»", () => {
  assert.equal(safeRequestReturn(MIS_SOLICITUDES), MIS_SOLICITUDES);
});
