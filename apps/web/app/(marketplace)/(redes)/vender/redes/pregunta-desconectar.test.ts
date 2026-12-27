/**
 * La pregunta de «Desconectar» y la de «Quitar y borrar». Su botón rojo puede salir justo
 * donde estaba el que la abrió, así que el segundo toque de un doble toque no cuenta. Y
 * mientras contesta se dice ahí dentro: con la pregunta abierta, un lector de pantalla no
 * lee la fila.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../../lib/pruebas/pintar-cliente";
import type { FormaDeSoltar } from "../../../../../lib/redes/estados-de-conexion";

const hueco = () => () => null;
const LAS_DOS = [["desconectar", "Desconectar"], ["quitar", "Quitar y borrar"]] as const;

interface Escena {
  como?: FormaDeSoltar;
  sePuedeConectar?: boolean;
  seBorra?: boolean;
  cuenta?: string | null;
}

async function pintarPregunta({ como = "desconectar", sePuedeConectar = true, seBorra = true, cuenta = "@panaderia.ejemplo" }: Escena = {}) {
  const pintor = pintorDeCliente();
  const [Dialog, DialogContent, DialogDescription, DialogTitle] = [hueco(), hueco(), hueco(), hueco()];
  const reloj = { ahora: 0 };
  const llamadas: string[] = [];
  const { PreguntaDesconectar } = await cargarReal<typeof import("./pregunta-desconectar")>("app/(marketplace)/(redes)/vender/redes/pregunta-desconectar.tsx", {
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/dialog": {
        Dialog, DialogContent, DialogDescription, DialogFooter: hueco(), DialogHeader: hueco(), DialogTitle,
      },
    },
    globales: { performance: { now: () => reloj.ahora } },
  });
  let soltando = false;
  const pregunta = pintor.montar(() => PreguntaDesconectar({
    como, red: "instagram", cuenta, abierta: true, soltando, sePuedeConectar, seBorra, restaurarFoco: () => {},
    onCerrar: () => { llamadas.push("cerrar"); },
    onConfirmar: () => { llamadas.push("confirmar"); },
  }), null);
  const propsDe = <P>(tipo: unknown) => buscarElementos(pregunta.arbol(), tipo)[0]!.props as P;
  return {
    llamadas,
    tocar: pregunta.tocar,
    pregunta: () => textoDe(propsDe<{ children: unknown }>(DialogTitle).children),
    dice: () => textoDe(propsDe<{ children: unknown }>(DialogDescription).children),
    /** Sale la pregunta: el diálogo pide dónde poner el foco. */
    saleEn: (ms: number) => {
      reloj.ahora = ms;
      propsDe<{ onOpenAutoFocus: (evento: object) => void }>(DialogContent).onOpenAutoFocus({ preventDefault: () => {} });
    },
    son: (ms: number) => { reloj.ahora = ms; },
    empieza: () => { soltando = true; },
    escape: () => propsDe<{ onOpenChange: (abierta: boolean) => void }>(Dialog).onOpenChange(false),
    botones: () => buscarElementos(pregunta.arbol(), "button").map(({ props }) => ({
      nombre: textoDe(props?.children), desactivado: props?.disabled === true, atenuado: props?.["aria-disabled"],
    })),
    seOye: () => buscarPorProp(buscarElementos(pregunta.arbol(), DialogContent), "role", "status").map(({ children }) => textoDe(children)),
  };
}

test("el segundo toque de un doble toque no confirma; uno aparte, sí", async () => {
  for (const [como, rojo] of LAS_DOS) {
    const pregunta = await pintarPregunta({ como });
    // Dos veces: la fila deja montada la pregunta, y al abrirla otra vez vuelve a empezar la cuenta.
    for (const sale of [10_000, 60_000]) {
      pregunta.llamadas.length = 0;
      pregunta.saleEn(sale);
      for (const tras of [0, 80, 350, 499]) {
        pregunta.son(sale + tras);
        await pregunta.tocar(rojo);
      }
      assert.deepEqual(pregunta.llamadas, []);
      pregunta.son(sale + 500);
      await pregunta.tocar(rojo);
      assert.deepEqual(pregunta.llamadas, ["confirmar"]);
    }
  }
});

test("dice qué se pierde y qué se queda, y si después no se va a poder volver", async () => {
  const DICE: Record<FormaDeSoltar, [pregunta: string, dice: string]> = {
    desconectar: [
      "¿Desconectar Instagram?",
      "Dejarás de recibir y contestar en VICINO los mensajes de Instagram. Tus conversaciones se quedan en Mensajes hasta 30 días; después se borran.",
    ],
    quitar: [
      "¿Quitar Instagram (@panaderia.ejemplo) y borrar sus conversaciones?",
      "Se borran ahora mismo de VICINO y no se pueden recuperar. En la app de Instagram no borramos nada.",
    ],
  };
  for (const [como] of LAS_DOS) {
    const [pregunta, dice] = DICE[como];
    const conPoder = await pintarPregunta({ como });
    assert.deepEqual([conPoder.pregunta(), conPoder.dice()], [pregunta, dice]);
    assert.equal((await pintarPregunta({ como, sePuedeConectar: false })).dice(), `${dice} Por ahora no podrás volver a conectarlo.`);
  }
  // A un número, Meta puede no darle nombre.
  assert.equal((await pintarPregunta({ como: "quitar", cuenta: null })).pregunta(), "¿Quitar Instagram y borrar sus conversaciones?");
  // Con la base de antes nada se borra solo: no se le dice que sí.
  assert.equal(
    (await pintarPregunta({ seBorra: false })).dice(),
    "Dejarás de recibir y contestar en VICINO los mensajes de Instagram. Tus conversaciones se quedan en Mensajes.",
  );
});

test("Cancelar contesta desde el primer momento", async () => {
  const pregunta = await pintarPregunta();
  pregunta.saleEn(10_000);
  await pregunta.tocar("Cancelar");
  assert.deepEqual(pregunta.llamadas, ["cerrar"]);
});

test("mientras contesta se oye en la pregunta, no se puede cerrar y los botones conservan el foco", async () => {
  const SE_OYE: Record<FormaDeSoltar, string> = { desconectar: "Desconectando… Instagram", quitar: "Quitando… Instagram" };
  for (const [como, rojo] of LAS_DOS) {
    const pregunta = await pintarPregunta({ como });
    // Vacío desde antes: un lector de pantalla solo lee lo que cambia en una región que ya estaba.
    assert.deepEqual(pregunta.seOye(), [""]);

    pregunta.empieza();
    assert.deepEqual(pregunta.seOye(), [SE_OYE[como]]);
    assert.deepEqual(pregunta.botones(), [
      { nombre: "Cancelar", desactivado: false, atenuado: true },
      { nombre: rojo, desactivado: false, atenuado: true },
    ]);
    await pregunta.tocar("Cancelar");
    pregunta.escape();
    assert.deepEqual(pregunta.llamadas, []);
  }
});
