/**
 * Quien ya abrió «Solicitudes» ve las que se publican después. La lista se guarda
 * al salir de la pantalla y, como ya había algo guardado, no se volvía a pedir:
 * se quedaba igual hasta cerrar la app.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../lib/pruebas/pintar-cliente";

type Gancho = typeof import("./use-request-page");
type Lista = ReturnType<Gancho["useRequestPage"]>;
type Respuesta = { data: unknown; error: unknown };
type Peticion = { cursor_id?: string; result_limit: number };

const ZONA = { lat: 19.04, lng: -98.2, radius: 5000 };
const fila = (n: number) => ({
  id: `s${n}`, title: `Solicitud ${n}`, created_at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
  categories: [], buyer_profile: { nombre: "Ana" },
});
/** De la más nueva a la más vieja, como las manda la base. */
const filas = (desde: number, hasta: number) => Array.from({ length: desde - hasta + 1 }, (_, i) => fila(desde - i));
const nombres = (desde: number, hasta: number) => filas(desde, hasta).map(({ id }) => id);
const guardada = (requests: ReturnType<typeof filas>, hasMore = false) => {
  const ultima = requests.at(-1);
  return { requests, hasMore, cursor: ultima ? { created_at: ultima.created_at, id: ultima.id } : null };
};
const llega = (data: unknown): Promise<Respuesta> => Promise.resolve({ data, error: null });
/** Contesta como la base: lo que sigue del cursor, hasta el tope pedido y nunca más de 50. */
const desdeLaBase = (todas: ReturnType<typeof filas>) => ({ cursor_id, result_limit }: Peticion) => {
  const inicio = cursor_id ? todas.findIndex(({ id }) => id === cursor_id) + 1 : 0;
  return llega(todas.slice(inicio, inicio + Math.min(result_limit, 50)));
};

/** Entra a la pantalla con el gancho de verdad y contesta sus peticiones en orden. */
async function entrar(inicial: ReturnType<typeof guardada> | null, respuestas: Array<(peticion: Peticion) => Promise<Respuesta>>) {
  const pintor = pintorDeCliente();
  const efectos: Array<() => void> = [];
  const cursores: unknown[] = [];
  const ventana = new EventTarget();
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const { useRequestPage } = await cargarReal<Gancho>("hooks/use-request-page.ts", {
    stubs: {
      react: { ...pintor.react, useCallback: (fn: unknown) => fn, useEffect: (efecto: () => void) => { efectos.push(efecto); } },
      "@/components/layout/session-data-provider": { useSessionUI: () => [inicial, () => {}] },
      "@/lib/supabase/client": {
        createClient: () => ({
          rpc: (_nombre: string, peticion: Peticion) => {
            cursores.push(peticion.cursor_id);
            return (respuestas.shift() ?? (() => { throw new Error("petición de más"); }))(peticion);
          },
        }),
      },
    },
    globales: { window: ventana, document: documento },
  });
  const vista = pintor.montar(() => useRequestPage(ZONA, null), {});
  const pintar = () => {
    const { requests, loading, error, hasMore } = vista.arbol() as Lista;
    return { ids: requests.map(({ id }) => id), loading, error, hasMore };
  };
  const alAbrir = pintar();
  efectos.splice(0).forEach((efecto) => efecto());
  return {
    alAbrir, cursores, ventana, documento,
    cargarMas: () => (vista.arbol() as Lista).loadMore(),
    despues: async () => { await new Promise((listo) => setTimeout(listo, 0)); return pintar(); },
  };
}

test("al volver, lo guardado se ve enseguida y lo nuevo entra sin pasar por «cargando»", async () => {
  const pantalla = await entrar(guardada(filas(2, 1)), [() => llega(filas(3, 1))]);
  assert.deepEqual(pantalla.alAbrir, { ids: ["s2", "s1"], loading: false, error: false, hasMore: false });
  assert.deepEqual(await pantalla.despues(), { ids: ["s3", "s2", "s1"], loading: false, error: false, hasMore: false });
  assert.deepEqual(pantalla.cursores, [undefined], "pide solo la primera página");
});

test("una lista que se guardó vacía también se vuelve a pedir", async () => {
  assert.deepEqual((await (await entrar(guardada([]), [() => llega(filas(1, 1))])).despues()).ids, ["s1"]);
});

test("si no se puede actualizar, lo guardado se queda sin aviso de error", async () => {
  for (const falla of [() => Promise.reject(new Error("sin red")), () => Promise.resolve({ data: null, error: { message: "no" } })]) {
    const pantalla = await entrar(guardada(filas(2, 1)), [falla]);
    assert.deepEqual(await pantalla.despues(), { ids: ["s2", "s1"], loading: false, error: false, hasMore: false });
  }
});

test("jalar para actualizar y volver a la app piden otra vez; un aviso del chat, no", async () => {
  const pantalla = await entrar(guardada([]), [() => llega([]), () => llega(filas(1, 1)), () => llega(filas(2, 1))]);
  assert.deepEqual((await pantalla.despues()).ids, []);
  pantalla.ventana.dispatchEvent(new CustomEvent("vicino:data-invalidated", { detail: "/api/session/chats" }));
  assert.deepEqual((await pantalla.despues()).ids, []);
  pantalla.ventana.dispatchEvent(new CustomEvent("vicino:data-invalidated"));
  assert.deepEqual((await pantalla.despues()).ids, ["s1"]);
  pantalla.documento.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual((await pantalla.despues()).ids, ["s2", "s1"]);
});

test("todo lo que ya se veía se pone al día, no solo la primera página", async () => {
  const base = desdeLaBase(filas(30, 1).filter(({ id }) => id !== "s8"));
  const pantalla = await entrar(guardada(filas(29, 6), true), [base, base]);
  const sinLa8 = (hasta: number) => nombres(30, hasta).filter((id) => id !== "s8");
  assert.deepEqual(await pantalla.despues(), { ids: sinLa8(6), loading: false, error: false, hasMore: true });
  void pantalla.cargarMas();
  assert.deepEqual(await pantalla.despues(), { ids: sinLa8(1), loading: false, error: false, hasMore: false });
  assert.deepEqual(pantalla.cursores, [undefined, "s6"], "«Cargar más» sigue desde la última");
});

test("con más tarjetas de las que la base entrega de una vez, las demás se quedan", async () => {
  const pantalla = await entrar(guardada(filas(60, 1)), [desdeLaBase(filas(61, 1))]);
  assert.deepEqual(await pantalla.despues(), { ids: nombres(61, 1), loading: false, error: false, hasMore: false });
});

test("si llegaron tantas que ya no enlazan, empieza de nuevo en vez de dejar un hueco", async () => {
  const pantalla = await entrar(guardada(filas(24, 13), true), [desdeLaBase(filas(60, 1))]);
  assert.deepEqual(await pantalla.despues(), { ids: nombres(60, 49), loading: false, error: false, hasMore: true });
});

test("«Cargar más» no se pierde por una actualización en camino", async () => {
  let soltar: (respuesta: Respuesta) => void = () => {};
  const pantalla = await entrar(guardada(filas(24, 13), true), [
    () => new Promise((listo) => { soltar = listo; }),
    () => llega(filas(12, 1)),
  ]);
  void pantalla.cargarMas();
  assert.deepEqual((await pantalla.despues()).ids, nombres(24, 1));
  soltar({ data: filas(25, 13), error: null });
  assert.deepEqual(await pantalla.despues(), { ids: nombres(25, 1), loading: false, error: false, hasMore: false });
});

test("sin nada guardado carga como siempre y avisa si falla", async () => {
  const pantalla = await entrar(null, [() => Promise.reject(new Error("sin red")), () => llega(filas(2, 1))]);
  assert.equal(pantalla.alAbrir.loading, true);
  assert.deepEqual(await pantalla.despues(), { ids: [], loading: false, error: true, hasMore: false });
  pantalla.ventana.dispatchEvent(new CustomEvent("vicino:data-invalidated"));
  assert.deepEqual(await pantalla.despues(), { ids: ["s2", "s1"], loading: false, error: false, hasMore: false });
});
