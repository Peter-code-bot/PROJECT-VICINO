import assert from "node:assert/strict";
import test from "node:test";
import { esRutaLegal } from "./rutas-legales";

test("las cuatro paginas legales y sus subrutas", () => {
  for (const r of ["/terminos", "/privacidad", "/eliminar-cuenta", "/terminos/proximos", "/privacidad/proxima", `/borrado-de-datos/${"0a".repeat(16)}`]) assert.equal(esRutaLegal(r), true, r);
});

test("nada mas: ni prefijos parecidos ni rutas normales ni vacio", () => {
  for (const r of ["", "/", "/perfil", "/terminosx", "/privacidad-extra", "/buscar", "/eliminar", "/borrado", "/borrado-de-datosx/1"]) assert.equal(esRutaLegal(r), false, r);
});
