/**
 * «Guardar» del diseño de la galería manda un guardado a la vez.
 *
 * Dos toques seguidos mandaban dos, y se podía seguir acomodando fotos con el
 * primero en camino: ganaba el que llegara al final, no lo que se veía.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const FOTOS = ["https://fotos.test/uno.jpg", "https://fotos.test/dos.jpg"];

interface Boton {
  disabled?: boolean;
  onClick(): unknown;
}

/** La galería de quien vende, con el diseño abierto y la base esperando a que la prueba conteste. */
async function editarGaleria() {
  const guardados: object[] = [];
  const respuestas: Array<(respuesta: { error: object | null }) => void> = [];
  const refrescar = espia();
  const avisar = espia();
  const pintor = pintorDeCliente();
  const { ProductGallery } = await cargarReal<{ ProductGallery: (props: object) => unknown }>("components/product/product-gallery.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { error: avisar } },
      "next/navigation": { useRouter: () => ({ refresh: refrescar }) },
      "@/lib/supabase/client": {
        createClient: () => ({
          from: () => ({
            update: (fila: object) => ({
              eq: () => new Promise((contestar) => {
                guardados.push(fila);
                respuestas.push(contestar);
              }),
            }),
          }),
        }),
      },
    },
    aislarEntrada: { reales: [] },
  });
  const galeria = pintor.montar(ProductGallery, { images: FOTOS, title: "Pozol", isOwner: true, productId: "p1" });
  await galeria.tocar("Editar diseño");

  const botones = () => buscarElementos(galeria.arbol(), "button")
    .map((boton) => ({ nombre: textoDe(boton).trim(), props: boton.props as unknown as Boton }));
  return {
    guardados,
    refrescar,
    avisar,
    abierta: () => !galeria.botones().includes("Editar diseño"),
    /** Los botones que responden al toque, sin contar los apagados. */
    activos: () => botones().filter(({ props }) => !props.disabled).map(({ nombre }) => nombre),
    guardar: () => {
      const boton = botones().find(({ nombre }) => nombre === "Guardar");
      assert.ok(boton, "se ve el botón Guardar");
      return boton.props;
    },
    contestar: (error: object | null) => respuestas.splice(0).forEach((responder) => responder({ error })),
  };
}

test("dos toques seguidos en Guardar mandan un solo guardado", async () => {
  const galeria = await editarGaleria();
  // El mismo botón, antes de que la pantalla se vuelva a pintar.
  const boton = galeria.guardar();
  const toques = [boton.onClick(), boton.onClick()];
  assert.equal(galeria.guardados.length, 1);

  galeria.contestar(null);
  await Promise.all(toques);
  assert.equal(galeria.refrescar.llamadas.length, 1);
  assert.equal(galeria.abierta(), false, "al guardar se cierra la edición");
});

test("mientras guarda no se puede acomodar, cancelar ni volver a guardar", async () => {
  const galeria = await editarGaleria();
  assert.ok(galeria.activos().length > 0);
  const guardado = galeria.guardar().onClick();
  assert.deepEqual(galeria.activos(), []);

  galeria.contestar(null);
  await guardado;
  assert.deepEqual(galeria.activos(), ["Editar diseño"]);
});

test("si no se pudo guardar, avisa y deja volver a intentarlo sin perder lo acomodado", async () => {
  const galeria = await editarGaleria();
  const primero = galeria.guardar().onClick();
  galeria.contestar({ message: "sin red" });
  await primero;
  assert.equal(galeria.avisar.llamadas.length, 1);
  assert.equal(galeria.abierta(), true);

  const segundo = galeria.guardar().onClick();
  galeria.contestar(null);
  await segundo;
  assert.equal(galeria.guardados.length, 2);
  assert.deepEqual(galeria.guardados[1], galeria.guardados[0]);
  assert.equal(galeria.abierta(), false);
});
