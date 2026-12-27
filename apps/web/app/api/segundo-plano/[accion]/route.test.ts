/** Lo que la app pide sola, por su ruta: contesta la acción de siempre, y solo a nuestra página. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

const SITIO = "https://vicinomarket.test";
const RESPUESTA = { error: "Inicia sesión para continuar." };
const COMUNIDADES = "@/app/(marketplace)/comunidades";
const ACCIONES: Record<string, string[]> = {
  "@/app/(marketplace)/actions": ["getMoreFeedProducts"],
  "@/app/(marketplace)/chat/actions": ["getMessagesBefore", "getTotalUnreadChats"],
  "@/app/(marketplace)/notificaciones/actions": ["getTotalUnreadNotifications"],
  [`${COMUNIDADES}/actions`]: ["cargarDescubrir", "cargarMuro", "cargarMuroUnificado", "estadoCuotaFundacion"],
  [`${COMUNIDADES}/acciones-buscar`]: ["buscarComunidades"],
  [`${COMUNIDADES}/acciones-eventos`]: ["cargarAsistentes"],
  [`${COMUNIDADES}/acciones-miembros`]: ["cargarNumeros", "cargarVetados"],
  [`${COMUNIDADES}/acciones-muro`]: ["cargarEventosDePublicaciones", "cargarPublicacionesGuardadas"],
  "@/app/actions/enlaces-negocio": ["registrarClicEnlaceNegocio"],
  "@/lib/atribucion/actions": ["claimCampaign", "rememberCampaign"],
};

async function pedir(accion: string, { origin = SITIO, body = "[]", contesta = async (): Promise<unknown> => RESPUESTA } = {}) {
  const pedidos: unknown[] = [];
  const anotar = (cual: string) => (...datos: unknown[]) => { pedidos.push([cual, ...datos]); return contesta(); };
  const { POST } = await cargarReal<typeof import("./route")>("app/api/segundo-plano/[accion]/route.ts", {
    stubs: {
      ...Object.fromEntries(Object.entries(ACCIONES).map(([modulo, nombres]) => [modulo, Object.fromEntries(nombres.map((nombre) => [nombre, anotar(nombre)]))])),
      "@/lib/net/anotar-sin-proxy": { anotarSinProxy: async () => {} },
    },
  });
  const respuesta = await POST(
    new NextRequest(`${SITIO}/api/segundo-plano/x`, { method: "POST", headers: { origin }, body }),
    { params: Promise.resolve({ accion }) },
  );
  const texto = await respuesta.text();
  return { pedidos, estado: respuesta.status, guardar: respuesta.headers.get("cache-control"), dice: texto ? JSON.parse(texto) as unknown : null };
}

test("cada nombre llega a su acción, con sus datos en orden, y vuelve lo que ella dice sin guardarse", async () => {
  for (const accion of Object.values(ACCIONES).flat()) {
    assert.deepEqual(await pedir(accion, { body: JSON.stringify([{ cursor: null }, "b", 30]) }), {
      pedidos: [[accion, { cursor: null }, "b", 30]], estado: 200, guardar: "no-store", dice: RESPUESTA,
    });
  }
});

test("un dato que no se dio le llega sin dar, para que ella ponga el suyo", async () => {
  const { pedidos } = await pedir("getMoreFeedProducts", { body: JSON.stringify(["cursor", undefined, 19.4, undefined]) });
  assert.deepEqual(pedidos, [["getMoreFeedProducts", "cursor", undefined, 19.4, undefined]]);
});

test("la que no contesta nada también termina bien", async () => {
  const { estado, dice } = await pedir("rememberCampaign", { body: '["CAMPANA"]', contesta: async () => {} });
  assert.deepEqual([estado, dice], [200, {}]);
});

test("a otro sitio, o a un pedido que no se entiende, no le lee nada", async () => {
  for (const [caso, estado] of [[{ origin: "https://otro.test" }, 403], [{ body: "[" }, 400]] as const) {
    const visto = await pedir("getTotalUnreadChats", caso);
    assert.deepEqual([visto.estado, visto.pedidos, visto.guardar], [estado, [], "no-store"]);
  }
});

test("con otro nombre no hace nada: ni las demás acciones, ni lo que todo objeto trae", async () => {
  for (const nombre of ["sendMessage", "constructor", "__proto__", "toString", ""]) {
    const { estado, pedidos } = await pedir(nombre);
    assert.deepEqual([estado, pedidos], [404, []], nombre);
  }
});
