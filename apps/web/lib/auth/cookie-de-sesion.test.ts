import assert from "node:assert/strict";
import { test } from "node:test";
import { cookieDeSesionEsDe, hayCookieDeSesion } from "./cookie-de-sesion";
import { cookieConSesion } from "../pruebas/cookie-con-sesion";

test("reconoce la sesión entera o en trozos, y no confunde lo que deja al irse", () => {
  for (const [cookies, hay] of [
    ["vicino_radio=5; sb-proyecto-auth-token=base64-eyJ", true],
    ["sb-proyecto-auth-token.0=base64-eyJ; sb-proyecto-auth-token.1=fQ", true],
    ["", false],
    ["vicino_radio=5", false],
    // Borrada pero aún con nombre, y la del inicio con Google a medias.
    ["sb-proyecto-auth-token=; vicino_radio=5", false],
    ["sb-proyecto-auth-token-code-verifier=abc", false],
    ["otra=sb-proyecto-auth-token=x", false],
  ] as const) {
    assert.equal(hayCookieDeSesion(cookies), hay, cookies);
  }
});

const LUPE = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";

test("dice si la sesión es de esa cuenta, venga la cookie entera o en trozos", () => {
  for (const trozos of [1, 3]) {
    const cookies = `vicino_radio=5; ${cookieConSesion(LUPE, trozos)}`;
    assert.equal(cookieDeSesionEsDe(cookies, LUPE), true, cookies);
    assert.equal(cookieDeSesionEsDe(cookies, TIENDA), false, cookies);
  }
});

test("los trozos se unen por su número, no por el orden en que llegan", () => {
  const cookies = cookieConSesion(LUPE, 12).split("; ").reverse().join("; ");
  assert.equal(cookieDeSesionEsDe(cookies, LUPE), true);
});

test("si no se puede saber de quién es, no es de esa cuenta", () => {
  const primerTrozo = cookieConSesion(LUPE, 3).split("; ")[0]!;
  for (const cookies of [
    "", "vicino_radio=5", "sb-proyecto-auth-token=", "sb-proyecto-auth-token-code-verifier=abc",
    "sb-proyecto-auth-token=base64-***", "sb-proyecto-auth-token=base64-bnVsbA", "sb-proyecto-auth-token=base64-e30", primerTrozo,
  ]) {
    assert.equal(cookieDeSesionEsDe(cookies, LUPE), false, cookies);
  }
});
