import assert from "node:assert/strict";
import test from "node:test";
import { PUBLIC_LOCATION_FALLBACK } from "@vicino/shared";
import {
  camposParaEnviar,
  direccionDelBuscador,
  direccionTrasMoverElPunto,
  instanteParaEnviar,
  valoresIniciales,
  type ValoresEvento,
} from "./formulario-evento";

// 01:30 UTC del 25 es el 24 a las 7:30 p.m. en Puebla (UTC-6). Con
// microsegundos, como los devuelve PostgREST.
const INICIO = "2026-12-25T01:30:00.123456+00:00";
const FIN = "2026-12-25T05:00:00+00:00";

const EVENTO = {
  titulo: "Bazar de diciembre",
  descripcion: "Ropa y comida",
  inicia_at: INICIO,
  termina_at: FIN,
  lugar_nombre: "Parque Juarez",
  lugar_direccion: "Av. Juarez 1, Puebla",
  lugar_lat: 19.04,
  lugar_lng: -98.2,
  cupo: 30,
};

function valores(cambios: Partial<ValoresEvento> = {}): ValoresEvento {
  return { ...valoresIniciales(EVENTO), ...cambios };
}

test("valores: un evento nuevo empieza vacio", () => {
  assert.deepEqual(valoresIniciales(), {
    titulo: "",
    descripcion: "",
    fechaInicio: "",
    horaInicio: "",
    conFin: false,
    fechaFin: "",
    horaFin: "",
    lugarNombre: "",
    lugarDireccion: "",
    lat: null,
    lng: null,
    cupo: "",
  });
});

test("valores: al editar, todo sale del evento en hora de Puebla", () => {
  assert.deepEqual(valoresIniciales(EVENTO), {
    titulo: "Bazar de diciembre",
    descripcion: "Ropa y comida",
    fechaInicio: "2026-12-24",
    horaInicio: "19:30",
    conFin: true,
    fechaFin: "2026-12-24",
    horaFin: "23:00",
    lugarNombre: "Parque Juarez",
    lugarDireccion: "Av. Juarez 1, Puebla",
    lat: 19.04,
    lng: -98.2,
    cupo: "30",
  });
});

test("valores: los NULL de la base quedan vacios", () => {
  const v = valoresIniciales({
    ...EVENTO,
    termina_at: null,
    lugar_direccion: null,
    lugar_lat: null,
    lugar_lng: null,
    cupo: null,
  });
  assert.equal(v.conFin, false);
  assert.equal(v.fechaFin, "");
  assert.equal(v.horaFin, "");
  assert.equal(v.lugarDireccion, "");
  assert.equal(v.lat, null);
  assert.equal(v.lng, null);
  assert.equal(v.cupo, "");
});

test("valores: media coordenada no es un punto", () => {
  const v = valoresIniciales({ ...EVENTO, lugar_lng: null });
  assert.equal(v.lat, null);
  assert.equal(v.lng, null);
});

test("instante: sin cambios vuelve la cadena original, tal cual", () => {
  assert.equal(instanteParaEnviar("2026-12-24", "19:30", INICIO), INICIO);
});

test("instante: si cambia, se arma desde la hora de Puebla", () => {
  assert.equal(instanteParaEnviar("2026-12-24", "20:00", INICIO), "2026-12-25T02:00:00.000Z");
  assert.equal(instanteParaEnviar("2026-12-24", "19:30", null), "2026-12-25T01:30:00.000Z");
});

test("instante: una fecha imposible lanza", () => {
  assert.throws(() => instanteParaEnviar("2026-02-31", "10:00", null), RangeError);
});

test("campos: al editar sin tocar nada, todo vuelve como estaba", () => {
  const r = camposParaEnviar(valores(), EVENTO);
  assert.deepEqual(r, {
    ok: true,
    campos: {
      titulo: "Bazar de diciembre",
      descripcion: "Ropa y comida",
      inicio: INICIO,
      fin: FIN,
      lugarNombre: "Parque Juarez",
      lugarDireccion: "Av. Juarez 1, Puebla",
      lat: 19.04,
      lng: -98.2,
      cupo: 30,
    },
  });
});

test("campos: sin fin, el fin va en null aunque quede algo escrito", () => {
  const r = camposParaEnviar(valores({ conFin: false }), EVENTO);
  assert.equal(r.ok && r.campos.fin, null);
});

test("campos: cupo vacio es sin cupo", () => {
  const r = camposParaEnviar(valores({ cupo: "" }), EVENTO);
  assert.equal(r.ok && r.campos.cupo, null);
});

test("campos: un evento nuevo convierte inicio y fin desde Puebla", () => {
  const r = camposParaEnviar(
    valores({ fechaInicio: "2026-12-31", horaInicio: "21:00", fechaFin: "2027-01-01", horaFin: "02:00" }),
    null,
  );
  assert.equal(r.ok && r.campos.inicio, "2027-01-01T03:00:00.000Z");
  assert.equal(r.ok && r.campos.fin, "2027-01-01T08:00:00.000Z");
});

test("campos: faltan la fecha o la hora de inicio", () => {
  assert.deepEqual(camposParaEnviar(valores({ horaInicio: "" }), null), {
    ok: false,
    error: "Elige la fecha y la hora de inicio.",
  });
  assert.deepEqual(camposParaEnviar(valores({ fechaInicio: "2026-02-31" }), null), {
    ok: false,
    error: "La fecha de inicio no es válida.",
  });
});

test("campos: con fin, faltan su fecha o su hora", () => {
  assert.deepEqual(camposParaEnviar(valores({ horaFin: "" }), null), {
    ok: false,
    error: "Elige la fecha y la hora de fin, o quita el fin.",
  });
  assert.deepEqual(camposParaEnviar(valores({ fechaFin: "2026-13-01" }), null), {
    ok: false,
    error: "La fecha de fin no es válida.",
  });
});

test("direccion del buscador: la etiqueta generica no es una direccion", () => {
  assert.equal(direccionDelBuscador(PUBLIC_LOCATION_FALLBACK), null);
  assert.equal(direccionDelBuscador("   "), null);
  assert.equal(direccionDelBuscador("  Av. Juarez 1, Puebla  "), "Av. Juarez 1, Puebla");
  assert.equal(direccionDelBuscador("x".repeat(250))?.length, 200);
});

// Lo que puso el mapa, lo que da para el punto nuevo y la guardada con el evento.
const DEL_MAPA = "Av. Reforma 2, Puebla";
const NUEVA = "Calle 5 de Mayo 10, Puebla";
const GUARDADA = valoresIniciales(EVENTO).lugarDireccion;

test("direccion tras mover el punto: la que da el mapa reemplaza a la que habia", () => {
  assert.equal(direccionTrasMoverElPunto("", null, NUEVA), NUEVA);
  assert.equal(direccionTrasMoverElPunto(DEL_MAPA, DEL_MAPA, NUEVA), NUEVA);
  assert.equal(direccionTrasMoverElPunto("Frente al kiosco", null, NUEVA), NUEVA);
  assert.equal(direccionTrasMoverElPunto("Av. Reforma 2, local 3", DEL_MAPA, NUEVA), NUEVA);
  assert.equal(direccionTrasMoverElPunto(GUARDADA, null, NUEVA), NUEVA);
});

test("direccion tras mover el punto: si el mapa no da ninguna, la que puso el se vacia", () => {
  assert.equal(direccionTrasMoverElPunto(DEL_MAPA, DEL_MAPA, null), "");
  // Ya vacia, sigue vacia.
  assert.equal(direccionTrasMoverElPunto("", null, null), "");
  assert.equal(direccionTrasMoverElPunto("", DEL_MAPA, null), "");
});

test("direccion tras mover el punto: si el mapa no da ninguna, lo escrito a mano y lo guardado se quedan", () => {
  assert.equal(direccionTrasMoverElPunto("Frente al kiosco", null, null), "Frente al kiosco");
  assert.equal(direccionTrasMoverElPunto("Frente al kiosco", DEL_MAPA, null), "Frente al kiosco");
  // La del mapa, corregida a mano: hasta un espacio de mas la hace otra.
  assert.equal(direccionTrasMoverElPunto("Av. Reforma 2, local 3", DEL_MAPA, null), "Av. Reforma 2, local 3");
  assert.equal(direccionTrasMoverElPunto(`${DEL_MAPA} `, DEL_MAPA, null), `${DEL_MAPA} `);
  // La guardada con el evento: no se sabe quien la puso.
  assert.equal(direccionTrasMoverElPunto(GUARDADA, null, null), GUARDADA);
});
