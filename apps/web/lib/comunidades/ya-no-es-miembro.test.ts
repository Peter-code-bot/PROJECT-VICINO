import assert from "node:assert/strict";
import test from "node:test";
import { traducirErrorComunidad, yaNoEsMiembro } from "./errores";

test("reconoce, ya traducido, lo que contesta la base al sacar a quien ya no esta", () => {
  const deLaBase = { code: "P0002", message: "Esa persona no es miembro de la comunidad." };
  assert.equal(yaNoEsMiembro(traducirErrorComunidad(deLaBase)), true);
});

test("los otros motivos de «Sacar» no se dan por hechos", () => {
  for (const motivo of [
    "Esa comunidad no está disponible.",
    "Un moderador solo puede sacar a miembros.",
    "Solo quien administra la comunidad puede hacer esto.",
    "No puedes sacar tu propia cuenta.",
    "Eso ya no está disponible.",
    "Vas muy rápido.",
  ]) {
    assert.equal(yaNoEsMiembro(motivo), false, motivo);
  }
});
