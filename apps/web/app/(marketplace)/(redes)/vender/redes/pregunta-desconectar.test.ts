/**
 * La pregunta de «Desconectar». Su botón rojo puede salir justo donde estaba el que la
 * abrió, así que el segundo toque de un doble toque no cuenta. Y mientras se desconecta
 * se dice ahí dentro: con la pregunta abierta, un lector de pantalla no lee la fila.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../../lib/pruebas/pintar-cliente";

const hueco = () => () => null;

async function pintarPregunta({ sePuedeConectar = true } = {}) {
  const pintor = pintorDeCliente();
  const [Dialog, DialogContent, DialogDescription] = [hueco(), hueco(), hueco()];
  const reloj = { ahora: 0 };
  const llamadas: string[] = [];
  const { PreguntaDesconectar } = await cargarReal<typeof import("./pregunta-desconectar")>("app/(marketplace)/(redes)/vender/redes/pregunta-desconectar.tsx", {
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/dialog": {
        Dialog, DialogContent, DialogDescription, DialogFooter: hueco(), DialogHeader: hueco(), DialogTitle: hueco(),
      },
    },
    globales: { performance: { now: () => reloj.ahora } },
  });
  let desconectando = false;
  const pregunta = pintor.montar(() => PreguntaDesconectar({
    red: "instagram", abierta: true, desconectando, sePuedeConectar, restaurarFoco: () => {},
    onCerrar: () => { llamadas.push("cerrar"); },
    onConfirmar: () => { llamadas.push("confirmar"); },
  }), null);
  const propsDe = <P>(tipo: unknown) => buscarElementos(pregunta.arbol(), tipo)[0]!.props as P;
  return {
    llamadas,
    tocar: pregunta.tocar,
    dice: () => textoDe(propsDe<{ children: unknown }>(DialogDescription).children),
    /** Sale la pregunta: el diálogo pide dónde poner el foco. */
    saleEn: (ms: number) => {
      reloj.ahora = ms;
      propsDe<{ onOpenAutoFocus: (evento: object) => void }>(DialogContent).onOpenAutoFocus({ preventDefault: () => {} });
    },
    son: (ms: number) => { reloj.ahora = ms; },
    empiezaADesconectar: () => { desconectando = true; },
    escape: () => propsDe<{ onOpenChange: (abierta: boolean) => void }>(Dialog).onOpenChange(false),
    botones: () => buscarElementos(pregunta.arbol(), "button").map(({ props }) => ({
      nombre: textoDe(props?.children), desactivado: props?.disabled === true, atenuado: props?.["aria-disabled"],
    })),
    seOye: () => buscarPorProp(buscarElementos(pregunta.arbol(), DialogContent), "role", "status").map(({ children }) => textoDe(children)),
  };
}

test("el segundo toque de un doble toque no desconecta; uno aparte, sí", async () => {
  const pregunta = await pintarPregunta();
  // Dos veces: la fila deja montada la pregunta, y al abrirla otra vez vuelve a empezar la cuenta.
  for (const sale of [10_000, 60_000]) {
    pregunta.llamadas.length = 0;
    pregunta.saleEn(sale);
    for (const tras of [0, 80, 350, 499]) {
      pregunta.son(sale + tras);
      await pregunta.tocar("Desconectar");
    }
    assert.deepEqual(pregunta.llamadas, []);
    pregunta.son(sale + 500);
    await pregunta.tocar("Desconectar");
    assert.deepEqual(pregunta.llamadas, ["confirmar"]);
  }
});

test("dice qué se pierde y qué se queda, y si después no se va a poder volver", async () => {
  const conPoder = "Dejarás de recibir y contestar en VICINO los mensajes de Instagram. Tus conversaciones se quedan en Mensajes.";
  assert.equal((await pintarPregunta()).dice(), conPoder);
  assert.equal((await pintarPregunta({ sePuedeConectar: false })).dice(), `${conPoder} Por ahora no podrás volver a conectarlo.`);
});

test("Cancelar contesta desde el primer momento", async () => {
  const pregunta = await pintarPregunta();
  pregunta.saleEn(10_000);
  await pregunta.tocar("Cancelar");
  assert.deepEqual(pregunta.llamadas, ["cerrar"]);
});

test("mientras se desconecta se oye en la pregunta, no se puede cerrar y los botones conservan el foco", async () => {
  const pregunta = await pintarPregunta();
  // Vacío desde antes: un lector de pantalla solo lee lo que cambia en una región que ya estaba.
  assert.deepEqual(pregunta.seOye(), [""]);

  pregunta.empiezaADesconectar();
  assert.deepEqual(pregunta.seOye(), ["Desconectando… Instagram"]);
  assert.deepEqual(pregunta.botones(), [
    { nombre: "Cancelar", desactivado: false, atenuado: true },
    { nombre: "Desconectar", desactivado: false, atenuado: true },
  ]);
  await pregunta.tocar("Cancelar");
  pregunta.escape();
  assert.deepEqual(pregunta.llamadas, []);
});
