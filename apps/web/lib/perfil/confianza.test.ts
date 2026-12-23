/**
 * «Verificado» sale de la identidad aprobada; el nivel, de la actividad. Aquí se separan.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { TRUST_LEVELS } from "@vicino/shared";
import { leerConfianza, nivelPorPuntos } from "./confianza";

test("«Verificado» lo dice la identidad aprobada, no el nivel", () => {
  for (const trust_level of Object.keys(TRUST_LEVELS)) {
    assert.equal(leerConfianza({ is_verified: true, trust_level }).verificada, true, trust_level);
    for (const is_verified of [false, null, undefined]) {
      assert.equal(leerConfianza({ is_verified, trust_level }).verificada, false, `${trust_level} con ${is_verified}`);
    }
  }
});

test("ningún nivel se llama «Verificado», y el de 50 puntos se llama «Activo»", () => {
  const nombres = Object.values(TRUST_LEVELS).map(({ label }) => label);
  assert.deepEqual(nombres, ["Nuevo", "Activo", "Confiable", "Estrella", "Élite"]);
  assert.equal(TRUST_LEVELS[leerConfianza({ trust_level: "verificado" }).nivel].label, "Activo");
});

test("la identidad aprobada no regala el nivel «Activo»: ese se gana con puntos", () => {
  // Al aprobar una identidad se guarda este mismo valor y se dan 30 puntos.
  assert.deepEqual(leerConfianza({ is_verified: true, trust_level: "verificado", trust_points: 30 }), { verificada: true, nivel: "nuevo" });
  assert.deepEqual(leerConfianza({ is_verified: true, trust_level: "verificado", trust_points: 50 }), { verificada: true, nivel: "verificado" });
  // Sin los puntos a la mano no se afirma que ya vendió.
  assert.deepEqual(leerConfianza({ is_verified: true, trust_level: "verificado" }), { verificada: true, nivel: "nuevo" });
  assert.deepEqual(leerConfianza({ is_verified: true, trust_level: "verificado", trust_points: null }), { verificada: true, nivel: "nuevo" });
});

test("aprobar la identidad tampoco baja de nivel a quien ya había ganado más puntos", () => {
  assert.equal(leerConfianza({ is_verified: true, trust_level: "verificado", trust_points: 230 }).nivel, "confiable");
  assert.equal(leerConfianza({ is_verified: true, trust_level: "verificado", trust_points: 1000 }).nivel, "elite");
});

test("los demás niveles salen tal como están guardados", () => {
  for (const trust_level of ["nuevo", "confiable", "estrella", "elite"]) {
    for (const is_verified of [true, false]) {
      assert.equal(leerConfianza({ is_verified, trust_level }).nivel, trust_level);
      assert.equal(leerConfianza({ is_verified, trust_level, trust_points: 75 }).nivel, trust_level);
    }
  }
});

test("un nivel que falta o que no existe es «Nuevo», y nunca truena", () => {
  for (const trust_level of [null, undefined, "", "new", "constructor", "toString", "Verificado"]) {
    assert.deepEqual(leerConfianza({ trust_level }), { verificada: false, nivel: "nuevo" }, String(trust_level));
  }
  assert.deepEqual(leerConfianza(null), { verificada: false, nivel: "nuevo" });
  assert.deepEqual(leerConfianza(undefined), { verificada: false, nivel: "nuevo" });
});

test("si no hay un nivel guardado que valga, lo dicen los puntos", () => {
  assert.equal(leerConfianza({ trust_level: null, trust_points: 60 }).nivel, "verificado");
  assert.equal(leerConfianza({ trust_level: "new", trust_points: 500 }).nivel, "estrella");
});

test("cada nivel empieza justo en sus puntos", () => {
  const niveles = Object.entries(TRUST_LEVELS);
  niveles.forEach(([nivel, { minPoints }], i) => {
    assert.equal(nivelPorPuntos(minPoints), nivel);
    if (i > 0) assert.equal(nivelPorPuntos(minPoints - 1), niveles[i - 1]![0]);
  });
  // Las cancelaciones restan: por debajo de cero también se es «Nuevo».
  assert.equal(nivelPorPuntos(-5), "nuevo");
  assert.equal(nivelPorPuntos(Number.NaN), "nuevo");
});
