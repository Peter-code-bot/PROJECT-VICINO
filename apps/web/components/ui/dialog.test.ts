/**
 * En el teléfono los diálogos dejan margen a los lados; antes tocaban los dos bordes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

const Pasa = ({ children }: { children?: ReactNode }) => children;
const Contenido = ({ className }: { className?: string }) => createElement("div", { role: "dialog", className });

/** Las clases de ancho con que queda el diálogo. */
async function anchos(className?: string): Promise<string[]> {
  const { DialogContent } = await cargarReal<{ DialogContent: ComponentType<{ className?: string }> }>("components/ui/dialog.tsx", {
    stubs: {
      "@radix-ui/react-dialog": {
        Root: Pasa, Trigger: Pasa, Portal: Pasa, Close: Pasa, Title: Pasa, Description: Pasa, Overlay: () => null, Content: Contenido,
      },
    },
  });
  const html = renderToStaticMarkup(createElement(DialogContent, { className }));
  return (html.match(/class="([^"]*)"/)?.[1] ?? "").split(" ").filter((clase) => /^(sm:)?(max-)?w-/.test(clase));
}

test("el diálogo deja 1rem a cada lado, también si quien lo abre solo pone su tope", async () => {
  assert.deepEqual(await anchos(), ["w-[calc(100%-2rem)]", "max-w-lg"]);
  assert.deepEqual(await anchos("max-w-sm"), ["w-[calc(100%-2rem)]", "max-w-sm"]);
  assert.deepEqual(await anchos("sm:max-w-[420px]"), ["w-[calc(100%-2rem)]", "max-w-lg", "sm:max-w-[420px]"]);
});

test("quien pone su propio ancho lo conserva: un cajón sigue llegando al borde", async () => {
  assert.deepEqual(await anchos("w-full max-w-md"), ["w-full", "max-w-md"]);
});
