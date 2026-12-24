import assert from "node:assert/strict";
import test from "node:test";
import { atiendeEl, cabeEnElHorario, DIAS_DE_LA_SEMANA, diaDeLaSemana, diaDelTurno, diasDelFormulario, textoDeAtencion, type HorarioDeAtencion } from "./dias-de-atencion";

const ENTRE_SEMANA = [1, 2, 3, 4, 5];
const DE_DIA = { empieza: "09:00", termina: "18:00" };
const DE_NOCHE = { empieza: "20:00", termina: "02:00" };

test("el dia de la semana es el de la fecha escrita, en cualquier zona horaria", () => {
  const zona = process.env.TZ;
  try {
    for (const otra of ["UTC", "America/Mexico_City", "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      process.env.TZ = otra;
      // El 21 de diciembre de 2026 es lunes.
      const semana = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"];
      assert.deepEqual(semana.map(diaDeLaSemana), [1, 2, 3, 4, 5, 6, 7], otra);
      assert.equal(diaDeLaSemana("2028-02-29"), 2, otra);
    }
  } finally {
    if (zona === undefined) delete process.env.TZ;
    else process.env.TZ = zona;
  }
});

test("atiende los dias elegidos, y todos si no se eligio ninguno", () => {
  assert.equal(atiendeEl(ENTRE_SEMANA, "2026-12-25"), true);
  assert.equal(atiendeEl(ENTRE_SEMANA, "2026-12-26"), false);
  assert.equal(atiendeEl(null, "2026-12-27"), true);
});

test("un turno es del dia de su fecha, y el de despues de medianoche, del dia en que empezo la jornada", () => {
  // 26 de diciembre: sabado.
  assert.equal(diaDelTurno("2026-12-26", "00:00", DE_DIA), 6);
  assert.equal(diaDelTurno("2026-12-25", "23:59", DE_DIA), 5);
  assert.equal(diaDelTurno("2026-12-26", "00:00", DE_NOCHE), 5);
  assert.equal(diaDelTurno("2026-12-26", "01:00:00", DE_NOCHE), 5);
  assert.equal(diaDelTurno("2026-12-26", "20:00", DE_NOCHE), 6);
  // La jornada del domingo termina el lunes de madrugada.
  assert.equal(diaDelTurno("2026-12-28", "01:00", DE_NOCHE), 7);
  // Sin horario escrito es de 9 a 18, y con la misma hora de inicio y de fin no hay noche.
  assert.equal(diaDelTurno("2026-12-26", "01:00", { empieza: null, termina: null }), 6);
  assert.equal(diaDelTurno("2026-12-26", "01:00", { empieza: "10:00", termina: "10:00" }), 6);
});

test("un turno cabe si empieza y termina dentro del horario, tambien del que pasa de medianoche", () => {
  const caben = (horario: HorarioDeAtencion, ...turnos: Array<[empieza: string, termina: string]>) =>
    turnos.map(([empieza, termina]) => cabeEnElHorario({ empieza, termina }, horario));
  assert.deepEqual(caben(DE_DIA, ["09:00", "10:00"], ["17:00", "18:00"], ["09:00", "18:00"]), [true, true, true]);
  // Antes de abrir, a la hora de cerrar, los dos, y de noche.
  assert.deepEqual(caben(DE_DIA, ["08:30", "09:30"], ["17:30", "18:30"], ["08:00", "19:00"], ["18:00", "19:00"], ["23:30", "00:30"]), Array(5).fill(false));
  assert.deepEqual(caben(DE_NOCHE, ["20:00", "21:00"], ["23:30", "00:30"], ["23:00", "00:00"], ["01:00", "02:00"]), Array(4).fill(true));
  assert.deepEqual(caben(DE_NOCHE, ["19:30", "20:30"], ["01:30", "02:30"], ["10:00", "11:00"], ["02:00", "03:00"]), Array(4).fill(false));
  const HASTA_MEDIANOCHE = { empieza: "20:00:00", termina: "00:00:00" };
  assert.deepEqual(caben(HASTA_MEDIANOCHE, ["23:00:00", "00:00:00"], ["23:30:00", "00:30:00"], ["00:00:00", "01:00:00"]), [true, false, false]);
  // Sin horario escrito es de 9 a 18, y con la misma hora de inicio y de fin no se da ninguna cita.
  assert.deepEqual(caben({ empieza: null, termina: null }, ["09:00", "10:00"], ["18:00", "19:00"]), [true, false]);
  assert.deepEqual(caben({ empieza: "10:00", termina: "10:00" }, ["10:00", "11:00"], ["15:00", "16:00"]), [false, false]);
});

test("del formulario salen en orden y sin repetir; los siete son «todos»", () => {
  assert.deepEqual(diasDelFormulario("5,1,3,1"), { dias: [1, 3, 5] });
  assert.deepEqual(diasDelFormulario("7"), { dias: [7] });
  assert.deepEqual(diasDelFormulario("1,2,3,4,5,6,7"), { dias: null });
  for (const mal of ["", ",", "0", "8", "1,8", "lunes", "1,,2", "1.5", "1;2", " ", "-1"]) {
    assert.equal(diasDelFormulario(mal), null, JSON.stringify(mal));
  }
});

test("la ficha lo dice en corto", () => {
  const dicho = (dias: number[] | null, horario = DE_DIA) => textoDeAtencion(dias, horario);
  assert.equal(dicho([1, 2, 3, 4, 5]), "Atiende de lunes a viernes, de 9 a 18 h");
  assert.equal(dicho([1, 2, 3, 4, 5, 6]), "Atiende de lunes a sábado, de 9 a 18 h");
  assert.equal(dicho(null), "Atiende todos los días, de 9 a 18 h");
  assert.equal(dicho([6, 7]), "Atiende los sábados y domingos, de 9 a 18 h");
  assert.equal(dicho([7]), "Atiende los domingos, de 9 a 18 h");
  assert.equal(dicho([1, 3, 5]), "Atiende los lunes, miércoles y viernes, de 9 a 18 h");
  assert.equal(dicho([1, 2, 3, 4, 5, 7]), "Atiende de lunes a viernes y los domingos, de 9 a 18 h");
  assert.equal(dicho([1, 3, 4, 5, 6, 7]), "Atiende los lunes y de miércoles a domingo, de 9 a 18 h");
  assert.equal(dicho([1, 2, 4, 5, 6]), "Atiende los lunes y martes, y de jueves a sábado, de 9 a 18 h");
  assert.equal(dicho([1, 3, 4, 5, 7]), "Atiende los lunes, de miércoles a viernes y los domingos, de 9 a 18 h");
  assert.equal(dicho([1, 2, 3, 5, 6, 7]), "Atiende de lunes a miércoles y de viernes a domingo, de 9 a 18 h");
});

test("el horario dice los minutos, la medianoche y si termina al dia siguiente", () => {
  const dicho = (empieza: string | null, termina: string | null) => textoDeAtencion([1, 2, 3], { empieza, termina });
  assert.equal(dicho("09:30:00", "18:00:00"), "Atiende de lunes a miércoles, de 9:30 a 18 h");
  assert.equal(dicho("20:00", "02:00"), "Atiende de lunes a miércoles, de 20 a 2 h del día siguiente");
  assert.equal(dicho("18:00", "00:00"), "Atiende de lunes a miércoles, de 18 a 24 h");
  assert.equal(dicho("00:00", "08:00"), "Atiende de lunes a miércoles, de 0 a 8 h");
  assert.equal(dicho(null, null), "Atiende de lunes a miércoles, de 9 a 18 h");
  // Con la misma hora de inicio y de fin, el horario está sin llenar y no se da ninguna cita.
  assert.equal(dicho("10:00", "10:00"), null);
});

test("cada dia tiene su letra y su nombre", () => {
  assert.equal(DIAS_DE_LA_SEMANA.map(({ letra }) => letra).join(" "), "L M M J V S D");
  assert.deepEqual(DIAS_DE_LA_SEMANA.map(({ dia }) => dia), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(new Set(DIAS_DE_LA_SEMANA.map(({ nombre }) => nombre)).size, 7);
});
