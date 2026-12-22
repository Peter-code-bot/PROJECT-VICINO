import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../lib/pruebas/cargar-real";

type Hook = typeof import("./use-visible-whatsapp-read");
type Resultado = () => Promise<{ ok: boolean }>;

const CONV = "11111111-1111-4111-8111-111111111111";
const AHORA = "2026-12-21T18:00:00+00:00";
const respiro = () => new Promise((listo) => setTimeout(listo, 5));

/** El hook real, con un useEffect que corre en el acto cuando cambian sus dependencias y una pagina de mentira que se oculta y se muestra. */
async function montar(porLeer: string | null, visible: boolean, marcar: Resultado = async () => ({ ok: true })) {
  const documento = Object.assign(new EventTarget(), { visibilityState: visible ? "visible" : "hidden" });
  const ventana = new EventTarget();
  const marcadas: unknown[] = [];
  let desmontar = () => {};
  let anteriores: unknown[] | undefined;
  const { useVisibleWhatsAppRead: marcarAlVerla } = await cargarReal<Hook>("hooks/use-visible-whatsapp-read.ts", {
    stubs: {
      react: {
        useEffect: (efecto: () => (() => void) | undefined, dependencias: unknown[]) => {
          if (anteriores && dependencias.every((d, i) => d === anteriores?.[i])) return;
          anteriores = dependencias;
          desmontar();
          desmontar = efecto() ?? (() => {});
        },
      },
      "@/app/(marketplace)/chat/whatsapp/actions": {
        marcarLeidaWhatsApp: (datos: unknown) => {
          marcadas.push(datos);
          return marcar();
        },
      },
    },
    globales: { document: documento, window: ventana },
  });
  const repintar = async (siguiente: string | null) => {
    marcarAlVerla(CONV, siguiente);
    await respiro();
  };
  await repintar(porLeer);
  const volver = async () => {
    documento.visibilityState = "visible";
    documento.dispatchEvent(new Event("visibilitychange"));
    ventana.dispatchEvent(new Event("focus"));
    await respiro();
  };
  return { marcadas, volver, repintar, desmontar: () => desmontar() };
}

test("con mensajes sin leer y la pagina a la vista, se marca leida una vez", async () => {
  const f = await montar(AHORA, true);
  assert.deepEqual(f.marcadas, [{ conversacionId: CONV }]);
  await f.volver();
  assert.equal(f.marcadas.length, 1, "volver a la pestana no la marca otra vez");
});

test("con la pestana oculta no se marca: el cliente no ve palomitas azules de alguien que no leyo", async () => {
  const f = await montar(AHORA, false);
  assert.deepEqual(f.marcadas, []);
  await f.volver();
  assert.equal(f.marcadas.length, 1, "se marca al volver, una sola vez");
});

test("con la conversacion abierta, un mensaje nuevo tambien se marca; pintarla otra vez sin nada nuevo, no", async () => {
  const f = await montar(AHORA, true);
  await f.repintar(AHORA);
  assert.equal(f.marcadas.length, 1);
  await f.repintar(null);
  await f.repintar("2026-12-21T18:05:00+00:00");
  assert.equal(f.marcadas.length, 2);
});

test("sin nada pendiente no se llama nunca", async () => {
  const f = await montar(null, true);
  await f.volver();
  assert.deepEqual(f.marcadas, []);
});

test("si marcar falla no queda un error suelto, y se intenta otra vez al volver a la pagina", async () => {
  for (const fallo of [async () => ({ ok: false }), async () => { throw new TypeError("Failed to fetch"); }] as Resultado[]) {
    const f = await montar(AHORA, true, fallo);
    assert.equal(f.marcadas.length, 1);
    await f.volver();
    assert.ok(f.marcadas.length > 1);
  }
});

test("al salir de la conversacion deja de escuchar", async () => {
  const f = await montar(AHORA, false);
  f.desmontar();
  await f.volver();
  assert.deepEqual(f.marcadas, []);
});
