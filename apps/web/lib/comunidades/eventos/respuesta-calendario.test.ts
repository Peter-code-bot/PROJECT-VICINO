import assert from "node:assert/strict";
import test from "node:test";
import type { EventoCalendario } from "./calendario";
import { respuestaCalendario } from "./respuesta-calendario";

const AHORA = new Date("2026-12-06T18:00:00.000Z");

function evento(cambios: Partial<EventoCalendario> = {}): EventoCalendario {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    titulo: "Bazar de diciembre",
    descripcion: "Ropa y comida",
    iniciaAt: "2026-12-25T01:30:00.000Z",
    terminaAt: null,
    lugarNombre: "Parque Juarez",
    lugarDireccion: "Av. Juarez 1, Puebla",
    lat: 19.04,
    lng: -98.2,
    url: "https://vicinomarket.com/comunidades/x/eventos/1",
    cancelado: false,
    ...cambios,
  };
}

test("calendario: sin sesion responde 401 y no se guarda", async () => {
  const res = respuestaCalendario(evento(), false, AHORA);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await res.text()).includes("BEGIN:VCALENDAR"), false);
});

test("calendario: sin sesion manda 401 aunque el evento no exista", () => {
  // La sesion se comprueba antes: sin ella no se sabe si el evento existe.
  assert.equal(respuestaCalendario(null, false, AHORA).status, 401);
});

test("calendario: con sesion y sin evento responde 404", async () => {
  const res = respuestaCalendario(null, true, AHORA);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await res.text()).includes("BEGIN:VCALENDAR"), false);
});

test("calendario: con evento responde 200 con el .ics y su UID", async () => {
  const res = respuestaCalendario(evento(), true, AHORA);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "text/calendar; charset=utf-8");
  assert.equal(res.headers.get("Content-Disposition"), 'attachment; filename="evento-vicino.ics"');
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  const cuerpo = await res.text();
  assert.ok(cuerpo.startsWith("BEGIN:VCALENDAR\r\n"));
  assert.ok(cuerpo.includes("UID:11111111-2222-3333-4444-555555555555@vicinomarket.com\r\n"));
  assert.ok(cuerpo.includes("STATUS:CONFIRMED\r\n"));
});

test("calendario: un evento cancelado sale con STATUS:CANCELLED", async () => {
  const res = respuestaCalendario(evento({ cancelado: true }), true, AHORA);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes("STATUS:CANCELLED\r\n"));
});
