import assert from "node:assert/strict";
import test from "node:test";
import {
  DOMINIOS_DE_PRUEBA,
  avisoSinMarcar,
  dominioDeCorreo,
  enTrozos,
  esDominioDePrueba,
  etiquetaCuentaInterna,
  notaDeComunidad,
  patronDeDominio,
  resumirComunidad,
} from "./cuentas-fuera-de-metricas";

// Cifras, UUID y correos inventados: el repositorio es publico y aqui no va
// ningun dato de produccion.
const interna = "00000000-0000-4000-8000-0000000000a1";
const otraInterna = "00000000-0000-4000-8000-0000000000a2";
const externa = "00000000-0000-4000-8000-0000000000b1";

test("los dominios de prueba son tres, en minusculas y sin arroba", () => {
  assert.deepEqual([...DOMINIOS_DE_PRUEBA], ["mock-appstore.vicino.mx", "demo.vicino.mx", "example.com"]);
});

test("el dominio se compara exacto y sin importar mayusculas", () => {
  assert.equal(dominioDeCorreo(" Vendedor01@Mock-AppStore.Vicino.MX "), "mock-appstore.vicino.mx");
  assert.equal(esDominioDePrueba("vendedor01@mock-appstore.vicino.mx"), true);
  assert.equal(esDominioDePrueba("COMPRADOR@DEMO.VICINO.MX"), true);
  assert.equal(esDominioDePrueba("diagnostico@example.com"), true);
  assert.equal(esDominioDePrueba("alguien@sub.mock-appstore.vicino.mx"), false, "un subdominio no es el lote");
  assert.equal(esDominioDePrueba("alguien@vicino.mx"), false, "el dominio padre no es de prueba");
  assert.equal(esDominioDePrueba("alguien@example.com.mx"), false, "otro dominio que empieza igual no es de prueba");
  assert.equal(esDominioDePrueba("mock-appstore.vicino.mx@ejemplo.mx"), false, "el dominio va despues de la ultima arroba");
  assert.equal(esDominioDePrueba("persona@ejemplo.mx"), false);
  for (const malo of [null, undefined, "", "sin-arroba", "@solo-dominio.mx", "nombre@"]) {
    assert.equal(esDominioDePrueba(malo), false);
    assert.equal(dominioDeCorreo(malo), null);
  }
});

test("el patron ILIKE ancla el dominio tras la arroba y escapa comodines", () => {
  assert.equal(patronDeDominio("mock-appstore.vicino.mx"), "%@mock-appstore.vicino.mx");
  assert.equal(patronDeDominio("a_b%c\\d.mx"), "%@a\\_b\\%c\\\\d.mx");
});

test("cada tipo de cuenta interna tiene su etiqueta; uno desconocido no rompe la lista", () => {
  assert.equal(etiquetaCuentaInterna("sintetica"), "Cuenta de demostración");
  assert.equal(etiquetaCuentaInterna("equipo"), "Cuenta del equipo");
  assert.equal(etiquetaCuentaInterna("prueba"), "Cuenta de prueba");
  assert.equal(etiquetaCuentaInterna("otro"), "Cuenta interna");
  assert.equal(etiquetaCuentaInterna("toString"), "Cuenta interna", "no lee propiedades heredadas del objeto");
});

test("enTrozos parte la lista sin perder ni repetir, y rechaza tamanos invalidos", () => {
  assert.deepEqual(enTrozos([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(enTrozos([], 100), []);
  assert.deepEqual(enTrozos([1, 2], 100), [[1, 2]]);
  assert.throws(() => enTrozos([1], 0), RangeError);
  assert.throws(() => enTrozos([1], 1.5), RangeError);
});

test("resta los perfiles de las cuentas internas, cada uno una sola vez", () => {
  const conteo = resumirComunidad({
    totalPerfiles: 100,
    totalConModoVendedor: 60,
    perfilesInternos: [
      { id: interna, es_vendedor: true },
      // La misma cuenta, repetida y en mayusculas.
      { id: interna.toUpperCase(), es_vendedor: true },
      { id: otraInterna, es_vendedor: false },
    ],
    idsDeDominioDePrueba: [],
  });
  assert.deepEqual(conteo, { usuarios: 98, conModoVendedor: 59, excluidas: 2, sinMarcar: 0 });
});

test("una cuenta con correo de prueba que no es interna sigue contando, y se avisa una vez", () => {
  const conteo = resumirComunidad({
    totalPerfiles: 10,
    totalConModoVendedor: 3,
    perfilesInternos: [{ id: interna, es_vendedor: null }],
    idsDeDominioDePrueba: [interna.toUpperCase(), externa, externa],
  });
  assert.deepEqual(conteo, { usuarios: 9, conModoVendedor: 3, excluidas: 1, sinMarcar: 1 });
});

test("sin cuentas internas el conteo es el total, y nunca baja de cero", () => {
  assert.deepEqual(
    resumirComunidad({ totalPerfiles: 5, totalConModoVendedor: 2, perfilesInternos: [], idsDeDominioDePrueba: [] }),
    { usuarios: 5, conModoVendedor: 2, excluidas: 0, sinMarcar: 0 },
  );
  assert.deepEqual(
    resumirComunidad({
      totalPerfiles: 1,
      totalConModoVendedor: 0,
      perfilesInternos: [
        { id: interna, es_vendedor: true },
        { id: otraInterna, es_vendedor: true },
      ],
      idsDeDominioDePrueba: [],
    }),
    { usuarios: 0, conModoVendedor: 0, excluidas: 2, sinMarcar: 0 },
  );
});

test("la nota y el aviso dicen cuantas, en singular o en plural, y callan en cero", () => {
  assert.equal(notaDeComunidad(0), null);
  assert.equal(notaDeComunidad(1), "Sin contar 1 cuenta interna (del equipo, de prueba o de demostración)");
  assert.equal(notaDeComunidad(7), "Sin contar 7 cuentas internas (del equipo, de prueba y de demostración)");
  assert.equal(avisoSinMarcar(0), null);
  assert.equal(
    avisoSinMarcar(1),
    "1 cuenta con correo de prueba no está marcada como interna: cuenta como real hasta que se marque.",
  );
  assert.equal(
    avisoSinMarcar(3),
    "3 cuentas con correo de prueba no están marcadas como internas: cuentan como reales hasta que se marquen.",
  );
});
