/** Pedir algo es de la cuenta: quien no ha entrado pasa por la pantalla de entrar y vuelve con lo que iba a pedir. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { loginPara, requiereSesion } from "./acceso-invitado";

const PEDIR = "/?feed=solicitudes&pedir=plomero+de+noche";

test("ver las solicitudes no pide cuenta; pedir algo, sí", () => {
  assert.equal(requiereSesion("/?feed=solicitudes"), false);
  assert.equal(requiereSesion(PEDIR), true);
});

test("después de entrar se vuelve a lo mismo", () => {
  assert.equal(new URL(loginPara(PEDIR), "https://x.invalid").searchParams.get("next"), PEDIR);
});
