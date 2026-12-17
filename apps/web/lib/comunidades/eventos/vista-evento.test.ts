import assert from "node:assert/strict";
import test from "node:test";
import {
  aEventoCalendario,
  estadoDelEvento,
  fechaCorta,
  primerEventoSinCancelar,
  rutaEvento,
  rutaIcs,
  textoCupo,
  textoCompartirEvento,
  textoHorario,
  urlPublicaEvento,
  type EventoLeido,
} from "./vista-evento";

const AHORA = new Date("2026-12-06T18:00:00.000Z");
const COMUNIDAD = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const EVENTO = "11111111-2222-3333-4444-555555555555";

function fila(cambios: Partial<EventoLeido> = {}): EventoLeido {
  return {
    id: EVENTO,
    community_id: COMUNIDAD,
    titulo: "Bazar de diciembre",
    descripcion: "Ropa y comida",
    inicia_at: "2026-12-25T01:30:00+00:00",
    termina_at: null,
    lugar_nombre: "Parque Juarez",
    lugar_direccion: "Av. Juarez 1, Puebla",
    lugar_lat: 19.04,
    lugar_lng: -98.2,
    foto_path: null,
    cupo: null,
    asistentes_count: 0,
    cancelado_at: null,
    post_id: null,
    yo_asisto: false,
    ...cambios,
  };
}

test("estado: proximo, sin cupo y sin cancelar", () => {
  assert.deepEqual(estadoDelEvento(fila(), AHORA), { cancelado: false, terminado: false, lleno: false });
});

test("estado: cancelado por cancelado_at", () => {
  assert.equal(estadoDelEvento(fila({ cancelado_at: "2026-12-05T10:00:00+00:00" }), AHORA).cancelado, true);
});

test("estado: sin hora de fin termina 4 h despues de empezar", () => {
  const hace3h = new Date(AHORA.getTime() - 3 * 3_600_000).toISOString();
  const hace5h = new Date(AHORA.getTime() - 5 * 3_600_000).toISOString();
  assert.equal(estadoDelEvento(fila({ inicia_at: hace3h }), AHORA).terminado, false);
  assert.equal(estadoDelEvento(fila({ inicia_at: hace5h }), AHORA).terminado, true);
});

test("estado: con hora de fin manda la hora de fin", () => {
  const inicio = "2026-12-06T10:00:00+00:00";
  assert.equal(estadoDelEvento(fila({ inicia_at: inicio, termina_at: "2026-12-06T17:59:00+00:00" }), AHORA).terminado, true);
  assert.equal(estadoDelEvento(fila({ inicia_at: inicio, termina_at: "2026-12-06T19:00:00+00:00" }), AHORA).terminado, false);
});

test("estado: lleno solo con cupo y sin lugares", () => {
  assert.equal(estadoDelEvento(fila({ cupo: 3, asistentes_count: 3 }), AHORA).lleno, true);
  assert.equal(estadoDelEvento(fila({ cupo: 3, asistentes_count: 2 }), AHORA).lleno, false);
  assert.equal(estadoDelEvento(fila({ cupo: null, asistentes_count: 500 }), AHORA).lleno, false);
});

test("proximo evento: el primero sin cancelar, en el orden en que llega", () => {
  const cancelado = fila({ id: "11111111-2222-3333-4444-000000000001", cancelado_at: "2026-12-05T10:00:00+00:00" });
  const siguiente = fila({ id: "11111111-2222-3333-4444-000000000002", inicia_at: "2026-12-26T01:30:00+00:00" });
  const despues = fila({ id: "11111111-2222-3333-4444-000000000003", inicia_at: "2026-12-27T01:30:00+00:00" });
  // La misma fila, no una copia: la pagina firma su foto y la pinta tal cual.
  assert.equal(primerEventoSinCancelar([cancelado, siguiente, despues]), siguiente);
  assert.equal(primerEventoSinCancelar([siguiente, cancelado, despues]), siguiente);
  assert.equal(primerEventoSinCancelar([cancelado, cancelado, despues]), despues);
});

test("proximo evento: ninguno si no hay o si todos estan cancelados", () => {
  assert.equal(primerEventoSinCancelar([]), null);
  const cancelados = [
    fila({ id: "11111111-2222-3333-4444-000000000001", cancelado_at: "2026-12-05T10:00:00+00:00" }),
    fila({ id: "11111111-2222-3333-4444-000000000002", cancelado_at: "2026-12-06T10:00:00+00:00" }),
  ];
  assert.equal(primerEventoSinCancelar(cancelados), null);
});

test("cupo: textos con y sin cupo", () => {
  assert.equal(textoCupo(0, null), "0 personas van");
  assert.equal(textoCupo(1, null), "1 persona va");
  assert.equal(textoCupo(12, null), "12 personas van");
  assert.equal(textoCupo(12, 30), "12 de 30 lugares ocupados");
  assert.equal(textoCupo(30, 30), "Cupo lleno (30 lugares)");
  assert.equal(textoCupo(1, 1), "Cupo lleno (1 lugar)");
});

test("horario: hora de Puebla, sin fin, mismo dia y otro dia", () => {
  // 01:30 UTC del 25 es el 24 a las 7:30 p.m. en Puebla (UTC-6).
  assert.equal(textoHorario("2026-12-25T01:30:00+00:00", null), "24/12/2026, 7:30 p.m.");
  assert.equal(
    textoHorario("2026-12-25T01:30:00+00:00", "2026-12-25T05:30:00+00:00"),
    "24/12/2026, 7:30 p.m. – 11:30 p.m.",
  );
  assert.equal(
    textoHorario("2026-12-25T01:30:00+00:00", "2026-12-25T08:00:00+00:00"),
    "24/12/2026, 7:30 p.m. – 25/12/2026, 2:00 a.m.",
  );
});

test("horario: una fecha ilegible no rompe la pagina", () => {
  assert.equal(textoHorario("no-es-fecha", null), "");
  assert.equal(textoHorario("2026-12-25T01:30:00+00:00", "no-es-fecha"), "24/12/2026, 7:30 p.m.");
});

test("fecha corta: dia y mes de Puebla", () => {
  assert.deepEqual(fechaCorta("2026-12-25T01:30:00+00:00"), { dia: "24", mes: "dic" });
  assert.deepEqual(fechaCorta("2027-01-01T06:00:00+00:00"), { dia: "1", mes: "ene" });
  assert.equal(fechaCorta("no-es-fecha"), null);
});

test("rutas: pagina del evento, url publica y .ics", () => {
  assert.equal(rutaEvento(COMUNIDAD, EVENTO), `/comunidades/${COMUNIDAD}/eventos/${EVENTO}`);
  const url = urlPublicaEvento(COMUNIDAD, EVENTO);
  assert.equal(new URL(url).pathname, `/comunidades/${COMUNIDAD}/eventos/${EVENTO}`);
  assert.equal(rutaIcs(url), `/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`);
  assert.equal(rutaIcs("https://vicinomarket.com/otra/cosa"), null);
  assert.equal(rutaIcs("no es url"), null);
});

test("calendario: mapea la fila y respeta los NULL", () => {
  const url = urlPublicaEvento(COMUNIDAD, EVENTO);
  assert.deepEqual(aEventoCalendario(fila(), url), {
    id: EVENTO,
    titulo: "Bazar de diciembre",
    descripcion: "Ropa y comida",
    iniciaAt: "2026-12-25T01:30:00+00:00",
    terminaAt: null,
    lugarNombre: "Parque Juarez",
    lugarDireccion: "Av. Juarez 1, Puebla",
    lat: 19.04,
    lng: -98.2,
    url,
    cancelado: false,
  });
  const cancelado = aEventoCalendario(
    fila({ cancelado_at: "2026-12-05T10:00:00+00:00", lugar_direccion: null, lugar_lat: null, lugar_lng: null }),
    url,
  );
  assert.equal(cancelado.cancelado, true);
  assert.equal(cancelado.lugarDireccion, null);
  assert.equal(cancelado.lat, null);
  assert.equal(cancelado.lng, null);
  // Una coordenada sin la otra no es un punto: van las dos o ninguna.
  const media = aEventoCalendario(fila({ lugar_lat: 19.04, lugar_lng: null }), url);
  assert.equal(media.lat, null);
  assert.equal(media.lng, null);
});

test("compartir evento: arma mensaje limpio con horario, lugar y enlace", () => {
  const url = urlPublicaEvento(COMUNIDAD, EVENTO);
  assert.equal(
    textoCompartirEvento({
      titulo: "  Bazar de diciembre ",
      comunidadNombre: "Mercado Centro",
      horario: "24/12/2026, 7:30 p.m.",
      lugarNombre: "Parque Juarez",
      url,
    }),
    `Bazar de diciembre (Mercado Centro) — 24/12/2026, 7:30 p.m. · Parque Juarez\n${url}`,
  );
  assert.equal(
    textoCompartirEvento({
      titulo: "Bazar",
      comunidadNombre: "",
      horario: "",
      lugarNombre: "",
      url,
    }),
    `Bazar\n${url}`,
  );
});
