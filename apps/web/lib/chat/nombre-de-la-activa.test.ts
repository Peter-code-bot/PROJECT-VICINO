/**
 * nombreDeLaActiva: con quien responde el chat de la cuenta activa
 * («Respondes como <A>»). Solo con la bandeja unificada encendida y otra cuenta
 * guardada; el nombre sale de la boveda con nombreVisible, como en la hoja
 * «Cuentas». Sin la activa en la boveda no hay nombre.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Cuenta } from "@/lib/cuentas/boveda";
import { nombreDeLaActiva } from "./nombre-de-la-activa";
import { respondesComo } from "./textos-de-cuenta";

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

function cuenta(userId: string, datos: Partial<Cuenta> = {}): Cuenta {
  return {
    userId,
    email: `${userId.slice(0, 4)}@prueba.test`,
    nombre: "",
    username: null,
    foto: null,
    accessToken: "access-de-prueba",
    refreshToken: "refresh-de-prueba",
    ultimoUso: 1,
    ...datos,
  };
}

const PEDRO = cuenta(A, { nombre: "Pedro Prueba", ultimoUso: 2 });
const TACOS = cuenta(B, { nombre: "Tacos Lupe" });

/** Corre `cuerpo` con el interruptor de la bandeja en `valor` y lo deja como estaba. */
function conInterruptor(valor: string | undefined, cuerpo: () => void): void {
  const antes = process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA;
  if (valor === undefined) delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA;
  else process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA = valor;
  try {
    cuerpo();
  } finally {
    if (antes === undefined) delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA;
    else process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA = antes;
  }
}

test("con otra cuenta guardada, el nombre de la activa sale de su entrada en la boveda", () => {
  conInterruptor("1", () => {
    assert.equal(nombreDeLaActiva([TACOS, PEDRO], A), "Pedro Prueba");
    assert.equal(respondesComo(nombreDeLaActiva([TACOS, PEDRO], A) ?? ""), "Respondes como Pedro Prueba");
  });
});

test("el nombre es el de nombreVisible: sin nombre, el usuario; sin usuario, el correo", () => {
  conInterruptor("1", () => {
    assert.equal(nombreDeLaActiva([TACOS, cuenta(A, { nombre: "  ", username: "pedro" })], A), "@pedro");
    assert.equal(nombreDeLaActiva([TACOS, cuenta(A, { email: "pedro@prueba.test" })], A), "pedro@prueba.test");
  });
});

test("sin la activa en la boveda no hay nombre que dar", () => {
  conInterruptor("1", () => {
    assert.equal(nombreDeLaActiva([TACOS], A), null);
  });
});

test("sin otra cuenta guardada, o sin sesion, no se pinta la linea", () => {
  conInterruptor("1", () => {
    assert.equal(nombreDeLaActiva([PEDRO], A), null);
    assert.equal(nombreDeLaActiva([], A), null);
    assert.equal(nombreDeLaActiva([TACOS, PEDRO], ""), null);
  });
});

test("con el interruptor apagado no hay nombre aunque haya varias cuentas", () => {
  for (const valor of [undefined, "0", "true"]) {
    conInterruptor(valor, () => {
      assert.equal(nombreDeLaActiva([TACOS, PEDRO], A), null, String(valor));
    });
  }
});
