import assert from "node:assert/strict";
import test from "node:test";
import { crearIcs, enlaceGoogleCalendar, type EventoCalendario } from "./calendario";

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

function desplegar(ics: string): string[] {
  return ics.replace(/\r\n /g, "").split("\r\n");
}

test("ics: escapes y CRLF", () => {
  const ics = crearIcs(evento({ titulo: "Bazar: ropa, comida; y mas \\ ok" }), AHORA);
  assert.ok(ics.includes("SUMMARY:Bazar: ropa\\, comida\\; y mas \\\\ ok\r\n"));
  // Solo CRLF: ningun LF suelto.
  assert.equal(ics.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(ics.replace(/\r\n/g, "").includes("\r"), false);
  assert.ok(ics.endsWith("\r\n"));
  const conSaltos = crearIcs(evento({ descripcion: "a\nb\r\nc" }), AHORA);
  assert.ok(desplegar(conSaltos).includes("DESCRIPTION:a\\nb\\nc\\n\\nhttps://vicinomarket.com/comunidades/x/eventos/1"));
});

test("ics: acentos, emoji y descripcion de 300 caracteres", () => {
  const larga = "Canción ñandú 🎉 ".repeat(30).slice(0, 300);
  const ics = crearIcs(evento({ descripcion: larga, titulo: "Fiesta 🎉 niños ñ" }), AHORA);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const lineas = ics.split("\r\n");
  for (const linea of lineas) {
    const bytes = new TextEncoder().encode(linea);
    assert.ok(bytes.length <= 75, `linea de ${bytes.length} bytes`);
    decoder.decode(bytes); // no lanza: ninguna linea parte un caracter UTF-8
  }
  const esperada = `DESCRIPTION:${larga}\n\nhttps://vicinomarket.com/comunidades/x/eventos/1`
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
  assert.ok(desplegar(ics).includes(esperada));
  assert.ok(desplegar(ics).includes("SUMMARY:Fiesta 🎉 niños ñ"));
});

test("ics: fin por defecto, cancelado, GEO y UID estable", () => {
  const ics = crearIcs(evento(), AHORA);
  const lineas = desplegar(ics);
  assert.equal(lineas[0], "BEGIN:VCALENDAR");
  for (const l of ["VERSION:2.0", "PRODID:-//VICINO//Comunidades//ES", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"]) {
    assert.ok(lineas.includes(l), l);
  }
  assert.ok(lineas.includes("UID:11111111-2222-3333-4444-555555555555@vicinomarket.com"));
  assert.ok(lineas.includes("DTSTAMP:20261206T180000Z"));
  assert.ok(lineas.includes("DTSTART:20261225T013000Z"));
  assert.ok(lineas.includes("DTEND:20261225T053000Z"));
  assert.ok(lineas.includes("LOCATION:Parque Juarez\\, Av. Juarez 1\\, Puebla"));
  assert.ok(lineas.includes("GEO:19.04;-98.2"));
  assert.ok(lineas.includes("URL:https://vicinomarket.com/comunidades/x/eventos/1"));
  assert.ok(lineas.includes("STATUS:CONFIRMED"));
  assert.equal(crearIcs(evento(), AHORA), ics);

  const fin = crearIcs(evento({ terminaAt: "2026-12-25T03:00:00.000Z" }), AHORA);
  assert.ok(desplegar(fin).includes("DTEND:20261225T030000Z"));

  const cancelado = desplegar(crearIcs(evento({ cancelado: true, lat: null, lng: null, lugarDireccion: null }), AHORA));
  assert.ok(cancelado.includes("STATUS:CANCELLED"));
  assert.ok(!cancelado.some((l) => l.startsWith("GEO:")));
  assert.ok(cancelado.includes("LOCATION:Parque Juarez"));
  assert.equal(cancelado.at(-1), "");
  assert.equal(cancelado.at(-2), "END:VCALENDAR");
});

test("google calendar", () => {
  const url = enlaceGoogleCalendar(evento({ titulo: "Bazar & feria" }));
  assert.ok(url.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE&text=Bazar%20%26%20feria&"));
  assert.ok(url.includes("&dates=20261225T013000Z/20261225T053000Z"));
  assert.ok(url.includes("&location=Parque%20Juarez%2C%20Av.%20Juarez%201%2C%20Puebla"));
  assert.ok(url.includes("&details="));
  assert.ok(url.endsWith("&ctz=America/Mexico_City"));
});
