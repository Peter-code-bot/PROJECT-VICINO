/**
 * Elegir la foto de una reseña. El almacén solo guarda JPG, PNG y WEBP, y el
 * formulario ofrecía también HEIC: la reseña fallaba al enviarla, ya escrita.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";

/** Los del almacén: supabase/migrations/20260320000017_storage_buckets.sql. */
const ADMITIDOS = ["image/jpeg", "image/png", "image/webp"];

async function montar() {
  const pintor = pintorDeCliente();
  const { ReviewForm } = await cargarReal<{ ReviewForm: (props: object) => unknown }>("app/(account)/historial/review/review-form.tsx", {
    stubs: { react: pintor.react },
    aislarEntrada: { reales: ["@/lib/utils", "@/lib/storage/cache"] },
  });
  const pintado = pintor.montar(ReviewForm, {
    saleConfirmationId: "c1", productId: "p1", reviewedId: "v1", reviewType: "buyer_to_seller", returnHref: "/historial",
  });
  const selector = () => {
    const elemento = buscarElementos(pintado.arbol(), "input").find(({ props }) => props?.type === "file");
    assert.ok(elemento?.props, "el formulario tiene selector de fotos");
    return elemento.props;
  };
  return {
    selector,
    elegir: (tipo: string) => {
      const files = [new File(["foto"], "foto", { type: tipo })];
      (selector().onChange as (evento: object) => void)({ target: { files, value: "foto" } });
      return textoDe(pintado.arbol());
    },
  };
}

test("el selector ofrece los formatos que el almacén guarda", async () => {
  assert.deepEqual(String((await montar()).selector().accept).split(","), ADMITIDOS);
});

for (const tipo of ["image/heic", "image/heif", "application/pdf"]) {
  test(`${tipo} se rechaza al elegirlo, antes de escribir la reseña`, async () => {
    assert.match((await montar()).elegir(tipo), /Ese formato no se admite\. Sube una foto en JPG, PNG o WEBP\./);
  });
}

test("los formatos admitidos pasan sin aviso", async () => {
  for (const tipo of ADMITIDOS) assert.doesNotMatch((await montar()).elegir(tipo), /no se admite|no es una imagen/);
});
