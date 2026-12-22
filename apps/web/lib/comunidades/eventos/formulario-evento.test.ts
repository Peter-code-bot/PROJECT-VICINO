import assert from "node:assert/strict";
import test from "node:test";
import { PUBLIC_LOCATION_FALLBACK } from "@vicino/shared";
import {
  camposParaEnviar,
  direccionDelBuscador,
  direccionTrasMoverElPunto,
  instanteParaEnviar,
  recordarPunto,
  SIN_PUNTO,
  valoresIniciales,
  type PuntoDelMapa,
  type UltimoPunto,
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

// Dos puntos, y las direcciones: la que puso el mapa, la que da ahora, una escrita y la guardada con el evento.
const AQUI = { lat: 19.04, lng: -98.2 };
const ALLA = { lat: 19.05, lng: -98.21 };
const DEL_MAPA = "Av. Reforma 2, Puebla";
const NUEVA = "Calle 5 de Mayo 10, Puebla";
const A_MANO = "Frente al kiosco";
const GUARDADA = valoresIniciales(EVENTO).lugarDireccion;

/** El ultimo punto fue AQUI, con la direccion que el mapa puso en el campo, o null si todavia la busca. */
const estaba = (direccion: string | null, escritaDespues = false): UltimoPunto => ({
  ...AQUI,
  direccion,
  escritaDespues,
  buscando: direccion === null,
});
/** El mapa manda otro punto. */
const otro = (direccion: string | null): PuntoDelMapa => ({ ...ALLA, direccion });
/** El mapa vuelve a avisar del mismo. */
const elMismo = (direccion: string | null): PuntoDelMapa => ({ ...AQUI, direccion });

test("direccion tras mover el punto: la que da el mapa reemplaza a la que habia", () => {
  assert.equal(direccionTrasMoverElPunto("", SIN_PUNTO, otro(NUEVA)), NUEVA);
  assert.equal(direccionTrasMoverElPunto(DEL_MAPA, estaba(DEL_MAPA), otro(NUEVA)), NUEVA);
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null), otro(NUEVA)), NUEVA);
  assert.equal(direccionTrasMoverElPunto("Av. Reforma 2, local 3", estaba(DEL_MAPA), otro(NUEVA)), NUEVA);
  assert.equal(direccionTrasMoverElPunto(GUARDADA, SIN_PUNTO, otro(NUEVA)), NUEVA);
});

test("direccion tras mover el punto: si el mapa no da ninguna, la que puso el se vacia", () => {
  assert.equal(direccionTrasMoverElPunto(DEL_MAPA, estaba(DEL_MAPA), otro(null)), "");
  // Ya vacia, sigue vacia.
  assert.equal(direccionTrasMoverElPunto("", SIN_PUNTO, otro(null)), "");
  assert.equal(direccionTrasMoverElPunto("", estaba(DEL_MAPA), otro(null)), "");
});

test("direccion tras mover el punto: si el mapa no da ninguna, lo escrito a mano y lo guardado se quedan", () => {
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null), otro(null)), A_MANO);
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(DEL_MAPA), otro(null)), A_MANO);
  // La del mapa, corregida a mano: hasta un espacio de mas la hace otra.
  assert.equal(
    direccionTrasMoverElPunto("Av. Reforma 2, local 3", estaba(DEL_MAPA), otro(null)),
    "Av. Reforma 2, local 3",
  );
  assert.equal(direccionTrasMoverElPunto(`${DEL_MAPA} `, estaba(DEL_MAPA), otro(null)), `${DEL_MAPA} `);
  // La guardada con el evento: no se sabe quien la puso.
  assert.equal(direccionTrasMoverElPunto(GUARDADA, SIN_PUNTO, otro(null)), GUARDADA);
});

test("direccion tras mover el punto: lo escrito despues de moverlo se queda si la del mapa llega tarde", () => {
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null, true), elMismo(NUEVA)), A_MANO);
  // Vaciar el campo tambien es cambiarlo.
  assert.equal(direccionTrasMoverElPunto("", estaba(null, true), elMismo(NUEVA)), "");
  // Y si el mapa avisa otra vez sin haberla encontrado.
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null, true), elMismo(null)), A_MANO);
  // Sin escribir nada despues de moverlo, la que llega tarde si entra: tambien sobre lo escrito antes.
  assert.equal(direccionTrasMoverElPunto("", estaba(null), elMismo(NUEVA)), NUEVA);
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null), elMismo(NUEVA)), NUEVA);
});

test("direccion tras mover el punto: elegir otra vez el mismo lugar trae de vuelta la del mapa", () => {
  // El ultimo aviso ya traia direccion: este no es una respuesta que llega tarde.
  assert.equal(
    direccionTrasMoverElPunto("Av. Reforma 2, local 3", estaba(DEL_MAPA, true), elMismo(DEL_MAPA)),
    DEL_MAPA,
  );
  // Si el mapa avisa primero sin ella, lo escrito espera a la que llega despues.
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(DEL_MAPA, true), elMismo(null)), A_MANO);
  const otraVez = recordarPunto(estaba(DEL_MAPA, true), elMismo(null));
  assert.deepEqual(otraVez, estaba(null));
  assert.equal(direccionTrasMoverElPunto(A_MANO, otraVez, elMismo(DEL_MAPA)), DEL_MAPA);
});

test("direccion tras mover el punto: lo escrito para un punto no vale para otro", () => {
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null, true), otro(NUEVA)), NUEVA);
  // Es otro punto en cuanto cambia una de las dos coordenadas.
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null, true), { ...otro(NUEVA), lat: AQUI.lat }), NUEVA);
  assert.equal(direccionTrasMoverElPunto(A_MANO, estaba(null, true), { ...otro(NUEVA), lng: AQUI.lng }), NUEVA);
  // Escrito antes del primer punto, o despues de quitar la ubicacion.
  assert.equal(direccionTrasMoverElPunto(A_MANO, { ...SIN_PUNTO, escritaDespues: true }, otro(NUEVA)), NUEVA);
});

test("recordar el punto: el nuevo, con la direccion que puso el mapa y sin nada escrito todavia", () => {
  assert.deepEqual(recordarPunto(SIN_PUNTO, otro(NUEVA)), {
    ...ALLA,
    direccion: NUEVA,
    escritaDespues: false,
    buscando: false,
  });
  assert.deepEqual(recordarPunto(estaba(DEL_MAPA, true), otro(null)), {
    ...ALLA,
    direccion: null,
    escritaDespues: false,
    buscando: true,
  });
  assert.deepEqual(recordarPunto(estaba(null), elMismo(NUEVA)), estaba(NUEVA));
});

test("recordar el punto: una direccion que no entro en el campo no cuenta como puesta por el mapa", () => {
  const despues = recordarPunto(estaba(null, true), elMismo(NUEVA));
  assert.deepEqual(despues, { ...estaba(null, true), buscando: false });
  // Aunque lo escrito sea lo mismo: con otro punto sin direccion, se queda.
  assert.equal(direccionTrasMoverElPunto(NUEVA, despues, otro(null)), NUEVA);
  // El mapa ya contesto: si avisa otra vez del mismo, es que se volvio a elegir.
  assert.equal(direccionTrasMoverElPunto(A_MANO, despues, elMismo(DEL_MAPA)), DEL_MAPA);
});
