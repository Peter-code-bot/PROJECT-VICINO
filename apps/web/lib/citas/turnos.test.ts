/** Los turnos que ofrece la hoja de agendar en la jornada que empieza un día, según el horario de la publicación. */
import assert from "node:assert/strict";
import test from "node:test";
import { turnosDeLaJornada } from "./turnos";

const VIERNES = "2027-01-08";

/** «08 17:00-18:00»: el día del mes, y de qué hora a qué hora. */
const turnos = (abre: string | null, cierra: string | null, minutos: number | null, dia = VIERNES) =>
  turnosDeLaJornada(dia, { appointment_start_time: abre, appointment_end_time: cierra, appointment_duration_minutes: minutos })
    .map(({ fecha, start, end }) => `${fecha.slice(8)} ${start}-${end}`);

test("van uno tras otro desde que abre, y el último puede terminar justo al cierre", () => {
  assert.deepEqual(turnos("09:00:00", "12:00:00", 60), ["08 09:00-10:00", "08 10:00-11:00", "08 11:00-12:00"]);
  assert.deepEqual(turnos("09:30", "11:00", 45), ["08 09:30-10:15", "08 10:15-11:00"]);
});

test("si el último no cabe entero, no se ofrece", () => {
  assert.deepEqual(turnos("10:15", "13:05", 60), ["08 10:15-11:15", "08 11:15-12:15"]);
  assert.deepEqual(turnos("09:00", "10:00", 90), []);
});

test("si el horario pasa de medianoche, los de la madrugada son del día siguiente", () => {
  assert.deepEqual(turnos("22:00", "02:00", 60), ["08 22:00-23:00", "08 23:00-00:00", "09 00:00-01:00", "09 01:00-02:00"]);
  assert.deepEqual(turnos("23:30", "01:00", 90), ["08 23:30-01:00"], "empieza antes de medianoche: es de ese día");
  assert.deepEqual(turnos("23:00", "01:00", 60, "2026-12-31").map((turno) => turno.slice(0, 2)), ["31", "01"]);
});

test("cerrar a medianoche es cerrar al final del día, se escriba 00:00 o 24:00", () => {
  const noche = ["08 20:00-22:00", "08 22:00-00:00"];
  assert.deepEqual([turnos("20:00", "00:00", 120), turnos("20:00", "24:00:00", 120)], [noche, noche]);
  assert.deepEqual(turnos("00:00", "24:00:00", 480), ["08 00:00-08:00", "08 08:00-16:00", "08 16:00-00:00"]);
});

test("con la misma hora de inicio y de fin no hay ninguno: el horario está sin llenar", () => {
  for (const hora of ["00:00", "09:00:00", "24:00:00"]) assert.deepEqual(turnos(hora, hora, 30), [], hora);
});

test("lo que falta es lo de siempre: de 9 a 18, y una hora", () => {
  const deSiempre = turnos("09:00", "18:00", 60);
  assert.equal(deSiempre.length, 9);
  for (const minutos of [null, 0]) assert.deepEqual(turnos(null, null, minutos), deSiempre, String(minutos));
});
