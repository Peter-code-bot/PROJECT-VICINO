/**
 * El navegador lee el `pattern` de un campo con la bandera «v». Con una que no entiende no avisa:
 * deja pasar cualquier cosa y solo lo dice en la consola. Pasó con «[0-9a-fA-F-]».
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const pantallas = ["app", "components"].flatMap((carpeta) =>
  readdirSync(join(WEB, carpeta), { recursive: true, encoding: "utf8" })
    .filter((ruta) => ruta.endsWith(".tsx"))
    .map((ruta) => join(carpeta, ruta)),
);

test("el navegador entiende las reglas de todos los campos", () => {
  const reglas = pantallas.flatMap((ruta) =>
    [...readFileSync(join(WEB, ruta), "utf8").matchAll(/\spattern="([^"]+)"/g)].map(([, regla = ""]) => ({ ruta, regla })));
  assert.ok(reglas.length >= 5, "ya no se encuentran las reglas: revisa cómo se buscan");
  for (const { ruta, regla } of reglas) {
    assert.doesNotThrow(() => new RegExp(`^(?:${regla})$`, "v"), `${ruta}: ${regla}`);
  }
});

test("el id de una persona pasa la regla del panel de pagos, y uno mocho no", () => {
  const regla = /name="userId"[^>]*pattern="([^"]+)"/.exec(readFileSync(join(WEB, "app/admin/pagos/panel-pagos.tsx"), "utf8"))?.[1];
  assert.ok(regla);
  const pasa = new RegExp(`^(?:${regla})$`, "v");
  assert.ok(pasa.test("00000000-0000-4000-8000-000000000001"));
  assert.ok(!pasa.test("00000000-0000-4000-8000-00000000000"));
});
