/** Corregir una respuesta ya publicada: antes solo se podía escribir una vez. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Resultado = { success: true } | { error: string };
const RESENA = "00000000-0000-4000-8000-00000000000b";

async function montar(respuestaActual: string | null, contestar: () => Promise<Resultado> = async () => ({ success: true })) {
  const pintor = pintorDeCliente();
  const mandadas = espia<[string, string]>();
  const avisos = espia<[string]>();
  const refrescos = espia();
  const { RespondForm } = await cargarReal<{ RespondForm: (props: object) => unknown }>("app/seller/reviews/respond-form.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ refresh: refrescos }) },
      sonner: { toast: { success: avisos, error: avisos } },
      "./actions": { respondToReview: (id: string, texto: string) => { mandadas(id, texto); return contestar(); } },
    },
  });
  const props = { reviewId: RESENA, respuestaActual };
  const pintado = pintor.montar(RespondForm, props);
  const caja = () => buscarElementos(pintado.arbol(), "textarea")[0]?.props;
  return {
    props, mandadas, avisos, refrescos, caja,
    tocar: pintado.tocar, botones: pintado.botones,
    texto: () => textoDe(pintado.arbol()),
    enfoca: (nombre: string) => buscarElementos(pintado.arbol(), "button").find((boton) => textoDe(boton) === nombre)?.props?.autoFocus === true,
    escribir: (value: string) => (caja()?.onChange as (evento: object) => void)({ target: { value } }),
    enviar: () => (buscarElementos(pintado.arbol(), "form")[0]?.props?.onSubmit as (evento: object) => Promise<void>)({ preventDefault: () => undefined }),
  };
}

test("editar abre una caja de varios renglones con lo que ya dice, y guardar enseña la nueva", async () => {
  const pantalla = await montar("Gracias por tu compra");
  assert.match(pantalla.texto(), /Tu respuesta: Gracias por tu compra/);
  assert.deepEqual(pantalla.botones(), ["Editar"]);

  await pantalla.tocar("Editar");
  assert.equal(pantalla.caja()?.value, "Gracias por tu compra");
  pantalla.escribir("Gracias.\nVuelve pronto. ");
  await pantalla.enviar();

  assert.deepEqual(pantalla.mandadas.llamadas, [[RESENA, "Gracias.\nVuelve pronto."]]);
  assert.match(pantalla.texto(), /Tu respuesta: Gracias\.\nVuelve pronto\./, "seguía enseñando la anterior hasta recargar");
  assert.deepEqual(pantalla.botones(), ["Editar"]);
  assert.equal(pantalla.refrescos.llamadas.length, 1);
});

test("lo que llega del servidor después manda sobre lo recién guardado", async () => {
  const pantalla = await montar("Una");
  await pantalla.tocar("Editar");
  pantalla.escribir("Dos");
  await pantalla.enviar();
  pantalla.props.respuestaActual = "Tres";
  assert.match(pantalla.texto(), /Tu respuesta: Tres/);
});

for (const llega of ["Dos", "Tres"]) {
  test(`cuando el servidor trae «${llega}», la guardada se suelta: si después vuelve la de antes, se ve la de antes`, async () => {
    const pantalla = await montar("Una");
    await pantalla.tocar("Editar");
    pantalla.escribir("Dos");
    await pantalla.enviar();
    pantalla.props.respuestaActual = llega;
    assert.match(pantalla.texto(), new RegExp(`Tu respuesta: ${llega}`));
    // La corrigen desde otro teléfono y queda como al principio.
    pantalla.props.respuestaActual = "Una";
    assert.match(pantalla.texto(), /Tu respuesta: Una/, "reaparecía la guardada aquí");
  });
}

test("cancelar no manda nada, deja la respuesta igual y al volver a editar no queda lo descartado", async () => {
  const pantalla = await montar("Gracias");
  await pantalla.tocar("Editar");
  pantalla.escribir("Otra cosa");
  await pantalla.tocar("Cancelar");
  assert.match(pantalla.texto(), /Tu respuesta: Gracias/);
  await pantalla.tocar("Editar");
  assert.equal(pantalla.caja()?.value, "Gracias");
  assert.equal(pantalla.mandadas.llamadas.length, 0);
});

test("la caja vacía o de puros espacios no se manda", async () => {
  const pantalla = await montar("Gracias");
  await pantalla.tocar("Editar");
  pantalla.escribir("  \n ");
  await assert.rejects(pantalla.tocar("Guardar"), /desactivado/);
  await pantalla.enviar();
  assert.equal(pantalla.mandadas.llamadas.length, 0);
});

test("dos envíos seguidos mandan uno, y mientras tanto no se puede cancelar", async () => {
  let contestar: (r: Resultado) => void = () => undefined;
  const pantalla = await montar("Gracias", () => new Promise((listo) => { contestar = listo; }));
  await pantalla.tocar("Editar");
  pantalla.escribir("Mil gracias");
  const primero = pantalla.enviar();
  const segundo = pantalla.enviar();
  await assert.rejects(pantalla.tocar("Cancelar"), /desactivado/);
  contestar({ success: true });
  await Promise.all([primero, segundo]);
  assert.equal(pantalla.mandadas.llamadas.length, 1);
});

for (const [caso, contestar, aviso] of [
  // Pudo llegar y perderse solo la contestación: no se afirma que no se guardó.
  ["sin red", async () => { throw new TypeError("Failed to fetch"); }, /^No sabemos si tu respuesta se guardó/],
  ["con un rechazo", async () => ({ error: "No se pudo publicar tu respuesta. Intenta de nuevo." }), /^No se pudo publicar/],
] as const) {
  test(`${caso}, lo escrito sigue en la caja y se puede reintentar`, async () => {
    const pantalla = await montar("Gracias", contestar);
    await pantalla.tocar("Editar");
    pantalla.escribir("Mil gracias");
    await pantalla.enviar();
    assert.equal(pantalla.caja()?.value, "Mil gracias");
    assert.match(String(pantalla.avisos.llamadas[0]?.[0]), aviso);
    assert.equal(pantalla.refrescos.llamadas.length, 0, "sin red, refrescar recarga la página entera y borra lo escrito");
    await pantalla.enviar();
    assert.equal(pantalla.mandadas.llamadas.length, 2);
  });
}

test("con el teclado no se pierde el lugar: abrir lleva a la caja y cerrar devuelve al botón", async () => {
  const pantalla = await montar("Gracias");
  assert.equal(pantalla.enfoca("Editar"), false, "al abrir la página, el foco no salta a una reseña");
  await pantalla.tocar("Editar");
  assert.equal(pantalla.caja()?.autoFocus, true);
  await pantalla.tocar("Cancelar");
  assert.equal(pantalla.enfoca("Editar"), true);
});

test("una reseña sin respuesta sigue ofreciendo responder, con la caja vacía", async () => {
  const pantalla = await montar(null);
  assert.deepEqual(pantalla.botones(), ["Responder"]);
  await pantalla.tocar("Responder");
  assert.equal(pantalla.caja()?.value, "");
  pantalla.escribir("Gracias");
  await pantalla.enviar();
  assert.match(pantalla.texto(), /Tu respuesta: Gracias/);
});
