import assert from "node:assert/strict";
import test from "node:test";
import { requiereSesion } from "./acceso-invitado";

const COMUNIDAD = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EVENTO = "11111111-2222-4333-8444-555555555555";

test("eventos de comunidad: la pagina del evento y su .ics no exigen sesion por adelantado", () => {
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`), false);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD.toUpperCase()}/eventos/${EVENTO.toUpperCase()}/`), false);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}?utm_source=whatsapp`), false);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`), false);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario/`), false);
});

test("eventos de comunidad: la comunidad, la lista, el muro y rutas invalidas siguen exigiendo sesion", () => {
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}`), true);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/eventos`), true);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/publicacion/${EVENTO}`), true);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/administrar`), true);
  assert.equal(requiereSesion(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}/editar`), true);
  assert.equal(requiereSesion("/comunidades/no-uuid/eventos/otro-uuid"), true);
});
