import assert from "node:assert/strict";
import { test } from "node:test";
import { hayCookieDeSesion } from "./cookie-de-sesion";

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
