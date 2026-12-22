/**
 * Toda ventana o menu propio se puede cerrar con el boton Atras de Android.
 *
 * handleBackButton (components/capacitor-init.tsx) solo reconoce una ventana
 * hecha a mano si lleva data-modal-open, y un menu si su boton lleva
 * aria-haspopup y aria-expanded. Los cierra mandando un Escape. Si falta la
 * marca, Atras saca a la persona de la pantalla; si falta el Escape, Atras no
 * hace nada.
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

test("cada ventana o menu propio dice que esta abierto y escucha Escape", () => {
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
      if (!/\baria-modal(?!="false")|\srole="(dialog|alertdialog|menu)"/.test(codigo)) return false;
      const diceAbierto = codigo.includes("data-modal-open") || (/\saria-haspopup=/.test(codigo) && /\saria-expanded=/.test(codigo));
      return !diceAbierto || !/useCerrarConEscape\(|"Escape"/.test(codigo);
    });
  assert.deepEqual(sinAtras, []);
  assert.match(readFileSync(RAIZ + "components/capacitor-init.tsx", "utf8"), /, \[aria-haspopup\]\[aria-expanded="true"\]'/);
});
