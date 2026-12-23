/**
 * La puerta de «Mis redes»: apagada, su dirección contesta 404, como si no existiera.
 *
 * La página también lo comprueba, pero su notFound() llega con la respuesta ya empezada
 * y sale con estado 200. El de la puerta solo sale como 404 si no hay ningún
 * loading.tsx por encima; por eso esta carpeta no cuelga de la de Vender, que tiene uno.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { cargarReal, WEB } from "../../../../../lib/pruebas/cargar-real";

const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const antes = process.env[BANDERA];
afterEach(() => {
  if (antes === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = antes;
});

async function pasar(bandera: string | undefined): Promise<unknown> {
  if (bandera === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = bandera;
  const { default: Puerta } = await cargarReal<{ default: (props: { children: unknown }) => unknown }>("app/(marketplace)/(redes)/vender/redes/layout.tsx", {
    stubs: { "next/navigation": { notFound: () => { throw new Error("NEXT_NOT_FOUND"); } } },
  });
  return Puerta({ children: "la página" });
}

for (const bandera of [undefined, "0", "true"]) {
  test(`con la bandera ${bandera ?? "sin poner"} no pasa nadie`, async () => {
    await assert.rejects(pasar(bandera), { message: "NEXT_NOT_FOUND" });
  });
}

test("encendida, deja pasar", async () => {
  assert.equal(await pasar("1"), "la página");
});

test("ningún loading.tsx queda por encima de la puerta", () => {
  const app = path.join(WEB, "app");
  const porEncima: string[] = [];
  for (let carpeta = path.dirname(__dirname); carpeta.startsWith(app); carpeta = path.dirname(carpeta)) porEncima.push(carpeta);
  assert.equal(porEncima.at(-1), app);
  assert.deepEqual(porEncima.filter((carpeta) => existsSync(path.join(carpeta, "loading.tsx"))), []);
});
