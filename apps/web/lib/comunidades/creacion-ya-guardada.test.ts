import { test } from "node:test";
import assert from "node:assert/strict";
import { creacionYaGuardada } from "./errores";

test("reconoce el rechazo por creation_id repetido, con o sin acento", () => {
  assert.equal(creacionYaGuardada("Esta creación ya no se puede repetir."), true);
  assert.equal(creacionYaGuardada("Esta creacion ya no se puede repetir."), true);
});

test("no confunde otros errores de fundar", () => {
  assert.equal(creacionYaGuardada("Ya existe una comunidad con ese nombre por aquí."), false);
  assert.equal(creacionYaGuardada("Algo salió mal. Intenta de nuevo."), false);
});
