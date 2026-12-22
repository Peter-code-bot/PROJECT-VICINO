/** Cuando se vuelve a pedir la lista de /chat por un cambio en las conversaciones de otra red. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cargarReal, espia } from "../../../../lib/pruebas/cargar-real";

type Modulo = typeof import("./whatsapp-en-vivo");

async function conectar(t: TestContext, props: Parameters<Modulo["WhatsAppEnVivo"]>[0], vigente = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pedidas = espia<[string]>();
  const escuchadas: unknown[] = [];
  let alCambiar = () => {};
  let alConectar: (estado: string) => void = () => {};
  const canal: object = {
    on: (_: string, filtro: { table: string }, aviso: () => void) => {
      escuchadas.push(filtro.table);
      alCambiar = aviso;
      return canal;
    },
    subscribe: (aviso?: (estado: string) => void) => {
      if (aviso) alConectar = aviso;
      return canal;
    },
  };
  const { WhatsAppEnVivo } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/whatsapp-en-vivo.tsx", {
    stubs: {
      react: { useEffect: (efecto: () => void) => efecto(), useEffectEvent: (f: unknown) => f },
      "@/lib/supabase/client": { createClient: () => ({ channel: () => canal }) },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({ registrar: (_: string, crear: (a: object) => void) => (crear({ vigente: () => vigente }), () => {}) }),
      },
      "@/lib/session-events": { invalidateSessionData: pedidas },
    },
  });
  WhatsAppEnVivo(props);
  const tras = (aviso: () => void) => {
    const antes = pedidas.llamadas.length;
    aviso();
    t.mock.timers.tick(1_000);
    return pedidas.llamadas.slice(antes);
  };
  return { escuchadas, cambia: () => tras(() => alCambiar()), conecta: (estado = "SUBSCRIBED") => tras(() => alConectar(estado)) };
}

const LISTA = [["/api/session/chats"]];

test("cada red escucha su tabla, y un cambio vuelve a pedir la lista", async (t) => {
  const redes = await conectar(t, { negocioId: "yo", tabla: "conversaciones_meta" });
  assert.deepEqual([redes.escuchadas, redes.cambia()], [["conversaciones_meta"], LISTA]);
});

test("sin decir la tabla, la de WhatsApp", async (t) => {
  assert.deepEqual((await conectar(t, { negocioId: "yo" })).escuchadas, ["conversaciones_whatsapp"]);
});

test("al conectarse pide la lista solo si falta un nombre: pudo llegar antes de empezar a escuchar", async (t) => {
  const falta = await conectar(t, { negocioId: "yo", tabla: "conversaciones_meta", faltanNombres: true });
  assert.deepEqual([falta.conecta("CHANNEL_ERROR"), falta.conecta()], [[], LISTA]);
});

test("un canal que ya se cambio por otro no pide nada", async (t) => {
  const viejo = await conectar(t, { negocioId: "yo", tabla: "conversaciones_meta", faltanNombres: true }, false);
  assert.deepEqual([viejo.cambia(), viejo.conecta()], [[], []]);
});

test("con todos los nombres, conectarse no pide nada", async (t) => {
  assert.deepEqual((await conectar(t, { negocioId: "yo", tabla: "conversaciones_meta" })).conecta(), []);
});
