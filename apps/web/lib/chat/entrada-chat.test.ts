import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const VENDEDOR = "11111111-1111-4111-8111-111111111111";
const OTRO = "22222222-2222-4222-8222-222222222222";
const FICHA = "33333333-3333-4333-8333-333333333333";
const CLAVE = "44444444-4444-4444-8444-444444444444";

type Modulo = typeof import("./entrada-chat");

/** Un navegador: cada `pestana()` es una página nueva que comparte el almacén. */
function navegador({ bloqueado = false } = {}) {
  const datos = new Map<string, string>();
  let ahora = 1_000_000;
  const acceso = <T>(operar: () => T): T => {
    if (bloqueado) throw new Error("Almacén bloqueado");
    return operar();
  };
  return {
    datos,
    pasar: (ms: number) => { ahora += ms; },
    pestana: () => cargarReal<Modulo>("lib/chat/entrada-chat.ts", {
      globales: {
        Date: { now: () => ahora },
        localStorage: {
          getItem: (clave: string) => acceso(() => datos.get(clave) ?? null),
          setItem: (clave: string, valor: string) => acceso(() => { datos.set(clave, valor); }),
          removeItem: (clave: string) => acceso(() => { datos.delete(clave); }),
        },
      },
    }),
  };
}

test("los enlaces conservan su dirección de siempre y nunca se precargan", async () => {
  const { enlaceAlChat } = await navegador().pestana();
  const casos: [Parameters<Modulo["enlaceAlChat"]>[0], string][] = [
    [{ vendedorId: VENDEDOR }, `/chat?seller=${VENDEDOR}`],
    [{ vendedorId: VENDEDOR, productoId: FICHA }, `/chat?seller=${VENDEDOR}&product=${FICHA}`],
    [{ vendedorId: VENDEDOR, productoId: FICHA, claveCompra: CLAVE }, `/chat?seller=${VENDEDOR}&product=${FICHA}&intent=buy&k=${CLAVE}`],
  ];
  for (const [entrada, href] of casos) {
    assert.equal(enlaceAlChat(entrada).href, href);
    assert.equal(enlaceAlChat(entrada).prefetch, false);
  }
});

test("un toque vale una vez y solo para esa conversación", async () => {
  const { enlaceAlChat, tomarToque } = await navegador().pestana();
  assert.equal(tomarToque({ sellerId: VENDEDOR, productId: FICHA }), false);

  enlaceAlChat({ vendedorId: VENDEDOR, productoId: FICHA }).onClick();
  assert.equal(tomarToque({ sellerId: OTRO, productId: FICHA }), false);
  assert.equal(tomarToque({ sellerId: VENDEDOR }), false);
  assert.equal(tomarToque({ sellerId: VENDEDOR, productId: FICHA, clave: CLAVE }), false);

  assert.equal(tomarToque({ sellerId: VENDEDOR, productId: FICHA }), true);
  assert.equal(tomarToque({ sellerId: VENDEDOR, productId: FICHA }), false);
});

test("el clic central vale en la pestaña que abre; el derecho no cuenta", async () => {
  const equipo = navegador();
  const ficha = await equipo.pestana();
  const compra = ficha.enlaceAlChat({ vendedorId: VENDEDOR, productoId: FICHA, claveCompra: CLAVE });

  compra.onAuxClick({ button: 2 });
  assert.equal((await equipo.pestana()).tomarToque({ sellerId: VENDEDOR, productId: FICHA, clave: CLAVE }), false);

  compra.onAuxClick({ button: 1 });
  assert.equal((await equipo.pestana()).tomarToque({ sellerId: VENDEDOR, productId: FICHA, clave: CLAVE }), true);
});

test("un toque que no llegó a abrir nada caduca y se borra", async () => {
  const equipo = navegador();
  const { enlaceAlChat, tomarToque } = await equipo.pestana();
  enlaceAlChat({ vendedorId: VENDEDOR }).onClick();
  equipo.pasar(5 * 60_000 + 1);
  assert.equal(tomarToque({ sellerId: VENDEDOR }), false);
  assert.equal(equipo.datos.size, 0);
});

test("con el almacén bloqueado el toque sigue valiendo una vez en la misma pestaña", async () => {
  const { enlaceAlChat, tomarToque } = await navegador({ bloqueado: true }).pestana();
  enlaceAlChat({ vendedorId: VENDEDOR }).onClick();
  assert.equal(tomarToque({ sellerId: VENDEDOR }), true);
  assert.equal(tomarToque({ sellerId: VENDEDOR }), false);
});
