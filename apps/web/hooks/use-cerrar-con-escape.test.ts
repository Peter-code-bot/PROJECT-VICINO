/**
 * Toda ventana propia se puede cerrar con el boton Atras de Android.
 *
 * handleBackButton (components/capacitor-init.tsx) solo reconoce una ventana
 * hecha a mano si lleva data-modal-open, y la cierra mandando un Escape. Si
 * falta la marca, Atras saca a la persona de la pantalla; si falta el Escape,
 * Atras no hace nada.
 *
 * Que se cierran de verdad lo prueba tests/app-movil-isolated.spec.ts en un
 * navegador, que no corre en la CI. Aqui solo se vigila que nadie las pierda.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** apps/web */
const RAIZ = fileURLToPath(new URL("../", import.meta.url));

/** Dialogos del panel de admin que todavia no lo cumplen. La lista solo mengua. */
const PENDIENTES = [
  "app/admin/moderation/report-row-actions.tsx",
  "app/admin/users/role-actions.tsx",
];

test("cada ventana propia lleva data-modal-open y escucha Escape", () => {
  const sinAtras = ["app", "components"]
    .flatMap((carpeta) =>
      readdirSync(RAIZ + carpeta, { recursive: true, encoding: "utf8" }).map(
        (ruta) => `${carpeta}/${ruta.replaceAll("\\", "/")}`,
      ),
    )
    .filter((ruta) => ruta.endsWith(".tsx"))
    .filter((ruta) => {
      // Sin comentarios: varios nombran la marca al explicarla. El `/*` de
      // accept="image/*" no abre ninguno.
      const codigo = readFileSync(RAIZ + ruta, "utf8").replace(/(?<=^|[\s{])\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, "");
      if (!/\baria-modal(?!="false")/.test(codigo)) return false;
      return !codigo.includes("data-modal-open") || !/useCerrarConEscape\(|"Escape"/.test(codigo);
    });
  assert.deepEqual(sinAtras.sort(), PENDIENTES);
});
