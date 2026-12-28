/**
 * El aviso de error aparece solo, lejos de donde se tocó: sin role="alert", un lector de pantalla no lo dice y parece
 * que el botón no hizo nada. Y la frase del pie se lee sobre su fondo oscuro.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { WEB } from "../../lib/pruebas/cargar-real";

const leer = (archivo: string) => readFileSync(path.join(WEB, archivo), "utf8");

for (const archivo of ["app/seller/cupones/nuevo/coupon-form.tsx", "app/seller/verificacion/verification-upload.tsx"]) {
  test(`el error de ${path.basename(archivo)} se anuncia`, () => {
    const avisos = leer(archivo).match(/<\w+ [^<>]*>\s*\{error\}/g) ?? [];
    assert.equal(avisos.length, 1);
    assert.match(avisos[0]!, /\srole="alert"/);
  });
}

/** Luminancia de un gris, de 0 a 255. */
const luz = (gris: number) => (gris / 255 <= 0.04045 ? gris / 255 / 12.92 : ((gris / 255 + 0.055) / 1.055) ** 2.4);

test("la frase del pie tiene contraste para leerse, en claro y en oscuro", () => {
  const pie = leer("components/layout/footer.tsx");
  const blanco = Number(/<p className="[^"]*\btext-white\/(\d+)\b[^"]*">\s*Tu mercado de confianza/.exec(pie)?.[1]) / 100;
  const fondos = [.../<footer className="bg-\[#(..)\1\1\] dark:bg-\[#(..)\2\2\]/.exec(pie)!].slice(1).map((par) => parseInt(par, 16));
  assert.equal(fondos.length, 2);
  for (const fondo of fondos) {
    const contraste = (luz(fondo + (255 - fondo) * blanco) + 0.05) / (luz(fondo) + 0.05);
    assert.ok(contraste >= 4.5, `${contraste.toFixed(1)} a 1`);
  }
});
