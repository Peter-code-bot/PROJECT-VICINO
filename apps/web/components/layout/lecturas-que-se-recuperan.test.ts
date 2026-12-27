/**
 * Mensajes y Perfil se quedaban con «No se pudo actualizar» hasta que alguien tocaba «Reintentar»: con poca señal no
 * llegan ni «online» ni «focus», que era lo único que volvía a pedirlos.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";
import { SessionCache } from "../../lib/session-cache";

type Proveedor = Pick<typeof import("./session-data-provider"), "useSessionData">;
interface Lectura { data?: string; error?: string }

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

/** Una pantalla que lee `clave` con la memoria de sesión de verdad, sin señal hasta que `hayRed`. */
async function abrir(clave: string) {
  const red = { hayRed: false, lecturas: 0 };
  const cache = new SessionCache("ana", async () => {
    red.lecturas += 1;
    if (!red.hayRed) throw new TypeError("Failed to fetch");
    return Response.json({ userId: "ana", value: "lo de hoy" });
  });
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const { useSessionData } = await cargarReal<Proveedor>("components/layout/session-data-provider.tsx", {
    stubs: {
      react: {
        ...efectos.react,
        createContext: () => null,
        useContext: () => cache,
        useLayoutEffect: () => {},
        useSyncExternalStore: (_oir: unknown, leer: () => unknown) => leer(),
      },
    },
    aislarEntrada: { reales: ["@/lib/net/reintento-solo"] },
    globales: { document: Object.assign(new EventTarget(), { visibilityState: "visible" }) },
  });
  const Pantalla = () => useSessionData<string>(clave);
  const pantalla = pintor.montar(Pantalla, undefined);
  const pintar = (): Lectura => {
    const { data, error } = pantalla.arbol() as Lectura;
    efectos.correr();
    return { data, error };
  };
  const pasan = async (segundos: number): Promise<Lectura> => {
    mock.timers.tick(segundos * 1_000);
    await new Promise(setImmediate);
    return pintar();
  };
  pintar();
  return { red, pasan, salir: efectos.salir };
}

test("lo que falló se vuelve a pedir solo, a los 4, 10, 20 y 30 segundos, hasta que llega", async () => {
  for (const clave of ["/api/session/chats?limit=30", "/api/session/profile?part=core"]) {
    const { red, pasan } = await abrir(clave);
    assert.match((await pasan(0.25)).error ?? "", /No se pudo actualizar/);
    let hechas = 1;
    for (const pausa of [4, 10, 20]) {
      await pasan(pausa - 1);
      assert.equal(red.lecturas, hechas, `${clave}, antes de ${pausa} s`);
      await pasan(1);
      hechas += 1;
      assert.equal(red.lecturas, hechas, `${clave}, a los ${pausa} s`);
    }
    red.hayRed = true;
    assert.deepEqual(await pasan(30), { data: "lo de hoy", error: undefined });
    await pasan(600);
    assert.equal(red.lecturas, hechas + 1, "ya llegó: no se pide más");
  }
});

test("al salir de la pantalla ya no se pide", async () => {
  const { red, pasan, salir } = await abrir("/api/session/chats?limit=30");
  await pasan(0.25);
  salir();
  mock.timers.tick(600_000);
  assert.equal(red.lecturas, 1);
});

test("el inicio no se pide solo: es la lectura más pesada", async () => {
  const { red, pasan } = await abrir("/api/session/home?zona=1");
  await pasan(0.25);
  await pasan(600);
  assert.equal(red.lecturas, 1);
});
