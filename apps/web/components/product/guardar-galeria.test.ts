/**
 * «Guardar» del diseño de la galería manda un guardado a la vez.
 *
 * Dos toques seguidos mandaban dos, y se podía seguir acomodando fotos con el
 * primero en camino: ganaba el que llegara al final, no lo que se veía. Y si la
 * respuesta no llegaba nunca, los botones se quedaban apagados.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { TOPE_ACCION_MS } from "../../lib/auth/con-tope";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

/** Deja correr las promesas pendientes sin mover el reloj de la prueba. */
const vuelta = () => new Promise<void>((listo) => setImmediate(listo));

const FOTOS = ["https://fotos.test/uno.jpg", "https://fotos.test/dos.jpg"];

interface Boton {
  "aria-label"?: string;
  className?: string;
  disabled?: boolean;
  onClick(evento?: object): unknown;
}

/** La galería de quien vende, con el diseño abierto y la base esperando a que la prueba conteste. */
async function editarGaleria() {
  const guardados: object[] = [];
  const respuestas: Array<{ contestar: (respuesta: { error?: string }) => void; cortar: (error: Error) => void }> = [];
  const refrescar = espia();
  const avisar = espia<[string]>();
  const pintor = pintorDeCliente();
  const { ProductGallery } = await cargarReal<{ ProductGallery: (props: object) => unknown }>("components/product/product-gallery.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { error: avisar } },
      "next/navigation": { useRouter: () => ({ refresh: refrescar }) },
      "@/app/(marketplace)/vender/guardar-galeria": {
        guardarDisenoDeGaleria: (pedido: object) => new Promise((contestar, cortar) => {
          guardados.push(pedido);
          respuestas.push({ contestar, cortar });
        }),
      },
    },
    aislarEntrada: { reales: ["@/lib/auth/con-tope", "@/lib/sin-lanzar", "@/lib/utils"] },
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
    apagados: () => botones().filter(({ props }) => props.disabled),
    /** Las clases de lo que envuelve a los tamaños de la primera foto. */
    renglonDeTamanos: () => String(buscarPorProp(galeria.arbol(), "role", "group")[0]?.className ?? ""),
    guardar: () => {
      const boton = botones().find(({ nombre }) => nombre === "Guardar");
      assert.ok(boton, "se ve el botón Guardar");
      return boton.props;
    },
    contestar: (error?: string) => respuestas.splice(0).forEach(({ contestar }) => contestar(error ? { error } : {})),
    cortar: (error: Error) => respuestas.splice(0).forEach(({ cortar }) => cortar(error)),
    /** Los que se tocan sobre cada foto, con su etiqueta. */
    sobreLasFotos: () => botones().filter(({ nombre }) => !["Guardar", "Cancelar", "Editar diseño"].includes(nombre)),
  };
}

test("dos toques seguidos en Guardar mandan un solo guardado", async () => {
  const galeria = await editarGaleria();
  // El mismo botón, antes de que la pantalla se vuelva a pintar.
  const boton = galeria.guardar();
  const toques = [boton.onClick(), boton.onClick()];
  assert.equal(galeria.guardados.length, 1);

  galeria.contestar();
  await Promise.all(toques);
  assert.equal(galeria.refrescar.llamadas.length, 1);
  assert.equal(galeria.abierta(), false, "al guardar se cierra la edición");
});

test("mientras guarda no se puede acomodar, cancelar ni volver a guardar", async () => {
  const galeria = await editarGaleria();
  assert.ok(galeria.activos().length > 0);
  const guardado = galeria.guardar().onClick();
  assert.deepEqual(galeria.activos(), []);

  galeria.contestar();
  await guardado;
  assert.deepEqual(galeria.activos(), ["Editar diseño"]);
});

test("lo que no responde mientras guarda se ve apagado", async (t) => {
  const galeria = await editarGaleria();
  // Este guardado se queda sin contestar: con el reloj de verdad, la prueba esperaría su límite completo.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  void galeria.guardar().onClick();
  const apagados = galeria.apagados();
  assert.ok(apagados.some(({ nombre }) => nombre === ""), "también las flechas, que no llevan texto");
  for (const { nombre, props } of apagados) assert.match(props.className ?? "", /\bdisabled:opacity-50\b/, nombre || "flecha");
});

test("si la respuesta no llega, los botones vuelven y el aviso no dice que falló", async (t) => {
  const galeria = await editarGaleria();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  void galeria.guardar().onClick();
  t.mock.timers.tick(TOPE_ACCION_MS - 1);
  await vuelta();
  assert.deepEqual(galeria.activos(), [], "todavía espera");

  t.mock.timers.tick(1);
  await vuelta();
  assert.ok(galeria.activos().includes("Guardar"), "se puede volver a guardar");
  assert.deepEqual(galeria.avisar.llamadas, [["No sabemos si se guardó el diseño de la galería. Toca Guardar otra vez."]]);
  assert.equal(galeria.refrescar.llamadas.length, 0);
  assert.equal(galeria.abierta(), true, "lo acomodado sigue ahí");

  const segundo = galeria.guardar().onClick();
  galeria.contestar();
  await segundo;
  assert.deepEqual(galeria.guardados[1], galeria.guardados[0]);
  assert.equal(galeria.abierta(), false);
});

test("si no se pudo guardar, avisa y deja volver a intentarlo sin perder lo acomodado", async () => {
  const galeria = await editarGaleria();
  const primero = galeria.guardar().onClick();
  galeria.contestar("Aviso sintético de la acción");
  await primero;
  assert.deepEqual(galeria.avisar.llamadas, [["Aviso sintético de la acción"]]);
  assert.equal(galeria.abierta(), true);

  const segundo = galeria.guardar().onClick();
  galeria.contestar();
  await segundo;
  assert.equal(galeria.guardados.length, 2);
  assert.deepEqual(galeria.guardados[1], galeria.guardados[0]);
  assert.equal(galeria.abierta(), false);
});

test("manda las fotos como quedaron y como estaban al abrir el diseño", async () => {
  const galeria = await editarGaleria();
  const [derecha] = galeria.sobreLasFotos().filter(({ props }) => props["aria-label"] === "Mover la foto 1 a la derecha");
  assert.ok(derecha);
  derecha.props.onClick({ stopPropagation: () => {} });
  const guardado = galeria.guardar().onClick();
  assert.deepEqual(galeria.guardados, [{
    id: "p1", fotos: [FOTOS[1], FOTOS[0]], antes: FOTOS, tamanos: [{ colSpan: 1, rowSpan: 1 }, { colSpan: 3, rowSpan: 2 }],
  }]);
  galeria.contestar();
  await guardado;
});

test("si la petición se corta o la página es de otra versión, avisa y deja volver a intentarlo", async () => {
  const deOtraVersion = Object.assign(new Error("sintetico"), { name: "UnrecognizedActionError" });
  for (const [error, aviso] of [[new TypeError("Failed to fetch"), /^No sabemos si se guardó/], [deOtraVersion, /^VICINO se actualizó/]] as const) {
    const galeria = await editarGaleria();
    const guardado = galeria.guardar().onClick();
    galeria.cortar(error);
    await guardado;
    assert.match(galeria.avisar.llamadas[0]![0], aviso);
    assert.deepEqual([galeria.abierta(), galeria.activos().includes("Guardar")], [true, true]);
  }
});

test("a 375 px, los botones sobre una foto de una columna miden 44 y caben", async () => {
  const galeria = await editarGaleria();
  const botones = galeria.sobreLasFotos();
  assert.deepEqual(botones.map(({ nombre, props }) => nombre || props["aria-label"]), [
    "S", "M", "L", "XL", "Mover la foto 1 a la derecha", "S", "M", "L", "XL", "Mover la foto 2 a la izquierda",
  ]);
  for (const { nombre, props } of botones) {
    assert.match(props.className ?? "", /(?=.*\bh-11\b)(?=.*\bw-11\b)(?=.*\bshrink-0\b)/, nombre || props["aria-label"]);
    // Agrandar el elegido lo sacaba de la foto.
    assert.doesNotMatch(props.className ?? "", /scale-/);
  }
  // Una columna deja 117 × 136: un renglón de flechas y dos de dos tamaños (88 + 4 de ancho, 44 + 88 de alto).
  assert.match(galeria.renglonDeTamanos(), /(?=.*\bflex-wrap\b)(?=.*\bgap-x-1\b)(?!.*\bgap-y?-\d)/);
});
