import assert from "node:assert/strict";
import test from "node:test";
import { TEXTOS_LEGALES } from "@vicino/shared";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { conTextosLegales, estadoLegal } from "../pruebas/textos-legales";
import { exentaDeConfirmacionLegal, legalStateSchema, rutaConfirmacionCuenta } from "./confirmacion-legal";

test("documentos distintos y estado coherente son necesarios para confirmar", () => {
  const documents = [
    { documento: "terminos", version: TEXTOS_LEGALES.terminos[0].version, confirmada: true },
    { documento: "aviso", version: TEXTOS_LEGALES.aviso[0].version, confirmada: true },
  ];
  assert.equal(legalStateSchema.safeParse({ confirmed: true, documents }).success, true);
  for (const invalid of [
    { confirmed: true, documents: [documents[0], documents[0]] },
    { confirmed: true, documents: [documents[0], { ...documents[1], confirmada: false }] },
    { confirmed: true, documents: [documents[0], { ...documents[1], version: "" }] },
    { confirmed: true, documents: [] },
  ]) assert.equal(legalStateSchema.safeParse(invalid).success, false);
});

test("si vale un texto que esta web no tiene, nadie se queda detenido y se avisa una sola vez", async () => {
  const sentry = sentryEspia();
  const { legalStateSchema: puerta, estadoEnLaBaseSchema, versionesPorConfirmar } = await cargarReal<typeof import("./confirmacion-legal")>("lib/auth/confirmacion-legal.ts", {
    stubs: { ...conTextosLegales({ terminos: ["7.1", "7.2"], aviso: ["8.4"] }), "@sentry/nextjs": sentry },
  });
  const pasa = (estado: object) => puerta.parse(estado).confirmed;
  // El cambio que esta web sí trae se sigue pidiendo.
  assert.equal(pasa(estadoLegal("7.2", "8.4", ["terminos"])), false);
  assert.equal(pasa(estadoLegal("7.2", "8.4")), true);
  assert.deepEqual(sentry.captureMessage.llamadas, []);
  // El que no trae, no: y si cambiaron los dos, tampoco se pide el otro, porque la base solo recibe el par completo.
  for (const estado of [estadoLegal("7.1", "8.5", ["aviso"]), estadoLegal("7.2", "8.5", ["terminos", "aviso"]), estadoLegal("7.1", "8.5", ["aviso"])]) {
    assert.equal(pasa(estado), true);
    assert.equal(versionesPorConfirmar(estadoEnLaBaseSchema.parse(estado)), null);
    assert.equal(estadoEnLaBaseSchema.parse(estado).confirmed, false, "lo que dice la base no se maquilla");
  }
  assert.equal(sentry.captureMessage.llamadas.length, 1);
  assert.deepEqual(versionesPorConfirmar(estadoEnLaBaseSchema.parse(estadoLegal("7.2", "8.4", ["terminos"]))), { terminos: "7.2", aviso: "8.4" });
  // Una respuesta que no se entiende sigue sin dejar pasar.
  assert.equal(puerta.safeParse({ confirmed: true }).success, false);
});

test("legales, baja, recuperación y callbacks siguen accesibles sin confirmación", () => {
  for (const path of ["/terminos", "/terminos/proximos", "/privacidad/proxima?version=9.9", "/privacidad?desde=registro", "/eliminar-cuenta", "/borrado-de-datos/codigo", "/confirmar-cuenta?next=%2F",
    "/auth/callback-server", "/callback", "/forgot-password", "/reset-password?token=local", "/segundo-factor?next=%2F", "/logout", "/cuenta-eliminada"])
    assert.equal(exentaDeConfirmacionLegal(path), true, path);
  for (const path of ["/", "/bienvenida", "/completar-perfil/usuario", "/perfil", "/vender", "/privacidad-maliciosa"])
    assert.equal(exentaDeConfirmacionLegal(path), false, path);
});

test("retorno del gate es local y no entra en bucle consigo mismo", () => {
  assert.equal(rutaConfirmacionCuenta("/bienvenida?next=%2Fbuscar"), "/confirmar-cuenta?next=%2Fbienvenida%3Fnext%3D%252Fbuscar");
  for (const unsafe of ["https://externo.example", "//externo.example", "/login", "/confirmar-cuenta?next=/vender"])
    assert.equal(rutaConfirmacionCuenta(unsafe), "/confirmar-cuenta?next=%2F");
});
