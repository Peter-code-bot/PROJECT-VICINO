/**
 * Botones redondos que se ven de 24 a 32 px y se tocan en 44: lo que crece es una capa invisible del propio botón
 * (after:), el mismo recurso de ui/dialog.tsx. Se lee cada botón del archivo donde vive y se mide con sus clases.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { WEB } from "../lib/pruebas/cargar-real";

const DEDO = 44;
type Boton = { atributos: Record<string, string>; clases: string[]; todo: string };

/** Los <button> del archivo, con el texto de cada atributo y las clases literales de su className. */
function botones(archivo: string): Boton[] {
  const fuente = ts.createSourceFile(archivo, readFileSync(path.join(WEB, archivo), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const salida: Boton[] = [];
  const visitar = (nodo: ts.Node): void => {
    if (ts.isJsxElement(nodo) && nodo.openingElement.tagName.getText() === "button") {
      const atributos: Record<string, string> = {};
      const clases: string[] = [];
      for (const atributo of nodo.openingElement.attributes.properties) {
        if (!ts.isJsxAttribute(atributo)) continue;
        atributos[atributo.name.getText()] = atributo.initializer?.getText() ?? "";
        if (atributo.name.getText() !== "className" || !atributo.initializer) continue;
        const literales = (n: ts.Node): void => {
          if (ts.isStringLiteralLike(n)) clases.push(...n.text.split(/\s+/).filter(Boolean));
          ts.forEachChild(n, literales);
        };
        literales(atributo.initializer);
      }
      salida.push({ atributos, clases, todo: nodo.getText() });
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(fuente);
  return salida;
}

/** Los px de una utilidad de Tailwind, que cuenta de 4 en 4. */
function px(clases: string[], utilidad: string): number | undefined {
  const clase = clases.find((c) => c.startsWith(`${utilidad}-`) && /^[\d.]+$/.test(c.slice(utilidad.length + 1)));
  return clase ? Number(clase.slice(utilidad.length + 1)) * 4 : undefined;
}

/** Lo que la capa invisible sale del botón por cada lado. */
function sale(clases: string[]) {
  const lado = (propia: string, eje: string) =>
    px(clases, `after:-${propia}`) ?? px(clases, `after:-inset-${eje}`) ?? px(clases, "after:-inset") ?? 0;
  return { arriba: lado("top", "y"), abajo: lado("bottom", "y"), izquierda: lado("left", "x"), derecha: lado("right", "x") };
}

const LISTA = [
  { que: "el corazón de las tarjetas", archivo: "components/product/product-card.tsx", busca: /Agregar a favoritos/, lado: 32, hueco: { abajo: 8, derecha: 8, arriba: 4, izquierda: 4 } },
  { que: "quitar una foto al publicar", archivo: "app/(marketplace)/vender/product-form.tsx", busca: /w-3\.5 h-3\.5 text-white/, lado: 24, hueco: { arriba: 4, derecha: 4 } },
  { que: "la X de las fotos en grande", archivo: "components/product/product-gallery.tsx", busca: /setLightbox\(null\)/, lado: 32, hueco: { arriba: 16, derecha: 16 } },
  { que: "la X del filtro de categorías", archivo: "components/shared/filtro-categorias-drawer.tsx", busca: /aria-label="Cerrar"/, lado: 32, hueco: { arriba: 12, abajo: 12, derecha: 20 } },
  { que: "limpiar la búsqueda de categorías", archivo: "components/shared/filtro-categorias-drawer.tsx", busca: /aria-label="Limpiar búsqueda"/, lado: 28, hueco: { derecha: 8 } },
  { que: "la X de pedir algo", archivo: "components/solicitudes/create-request-drawer.tsx", busca: /aria-label="Cerrar"/, lado: 32, hueco: { arriba: 12, abajo: 12, derecha: 20 } },
  // Entre renglones hay 12 px y cada etiqueta pone 4 propios: 10 por lado es lo más que cabe sin pisar a la de abajo.
  { que: "quitar una categoría de lo que se pide", archivo: "components/solicitudes/create-request-drawer.tsx", busca: /Quitar \$\{cat\.nombre\}/, lado: 24, hueco: { arriba: 10, abajo: 10, derecha: 12 } },
  { que: "la X de fundar comunidad", archivo: "components/comunidades/fundar-drawer.tsx", busca: /aria-label="Cerrar"/, lado: 32, hueco: { arriba: 12, abajo: 12, derecha: 20 } },
  { que: "la X de los integrantes", archivo: "components/comunidades/comunidad-miembros-drawer.tsx", busca: /aria-label="Cerrar"/, lado: 32, hueco: { arriba: 12, abajo: 12, derecha: 20, izquierda: 12 } },
  { que: "la X de mover el centro", archivo: "components/comunidades/admin/mover-centro-sheet.tsx", busca: /aria-label="Cerrar"/, lado: 40, hueco: { arriba: 12, abajo: 12, derecha: 16, izquierda: 12 } },
  { que: "la X de una foto de comunidad", archivo: "components/comunidades/post-card.tsx", busca: /setAbierta\(null\)/, lado: 36, hueco: { arriba: 16, derecha: 16 } },
  { que: "la X de una foto del chat", archivo: "app/(marketplace)/chat/[id]/message-photos.tsx", busca: /setAbierta\(null\)/, lado: 36, hueco: { arriba: 16, derecha: 16 } },
] as const;

for (const { que, archivo, busca, lado, hueco } of LISTA) {
  test(`${que}: se toca en ${DEDO} px, se ve igual y no se encima`, () => {
    const hallados = botones(archivo).filter((boton) => busca.test(boton.todo));
    assert.equal(hallados.length, 1, `${hallados.length} botones en ${archivo}`);
    const { clases, todo } = hallados[0]!;
    // Los de las fotos en grande no declaran medida: miden su dibujo más su relleno.
    const dibujo = /<X className="([^"]*)"/.exec(todo)?.[1]?.split(" ") ?? [];
    const medida = (eje: "h" | "w") => px(clases, eje) ?? (px(dibujo, eje) ?? 0) + 2 * (px(clases, "p") ?? 0);
    assert.deepEqual([medida("h"), medida("w")], [lado, lado], "el botón no crece");
    const crece = sale(clases);
    assert.ok(lado + crece.arriba + crece.abajo >= DEDO, `alto ${lado + crece.arriba + crece.abajo}`);
    assert.ok(lado + crece.izquierda + crece.derecha >= DEDO, `ancho ${lado + crece.izquierda + crece.derecha}`);
    assert.ok(clases.includes("after:absolute") && clases.includes("after:content-['']"), clases.join(" "));
    // Sin un botón posicionado, la capa se mediría contra la ventana entera.
    assert.ok(clases.includes("relative") !== clases.includes("absolute"), clases.join(" "));
    for (const [borde, tope] of Object.entries(hueco)) {
      assert.ok(crece[borde as keyof typeof crece] <= tope, `${borde}: sale ${crece[borde as keyof typeof crece]} y caben ${tope}`);
    }
  });
}

test("entre renglones de categorías elegidas caben las dos zonas que se tocan", () => {
  const fuente = readFileSync(path.join(WEB, "components/solicitudes/create-request-drawer.tsx"), "utf8");
  const renglones = /<div className="([^"]*)">\s*\{categories\.map/.exec(fuente)?.[1]?.split(" ") ?? [];
  assert.ok((px(renglones, "gap-y") ?? px(renglones, "gap") ?? 0) >= 12, renglones.join(" "));
});

test("quitar una foto y cerrar las fotos en grande dicen su nombre", () => {
  const quitar = botones("app/(marketplace)/vender/product-form.tsx").find((boton) => /w-3\.5 h-3\.5 text-white/.test(boton.todo));
  assert.match(quitar?.atributos["aria-label"] ?? "", /"Quitar foto"/);
  assert.match(quitar?.atributos["aria-label"] ?? "", /isVideo \? "Quitar video"/);
  const cerrar = botones("components/product/product-gallery.tsx").find((boton) => /setLightbox\(null\)/.test(boton.todo));
  assert.equal(cerrar?.atributos["aria-label"], '"Cerrar"');
  assert.equal(cerrar?.atributos.type, '"button"');
});
