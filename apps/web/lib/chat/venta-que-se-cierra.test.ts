/**
 * Rechazar o cancelar una venta desde el chat, en los archivos reales: la otra persona se entera en su
 * campana y con un mensaje en el chat, una sola vez; y si un aviso falla, la venta se queda cerrada.
 * Entre dos personas bloqueadas, o con la otra cuenta suspendida, solo se puede cancelar, y sin avisos.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { getNotificationHref } from "../notificaciones/destino";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, errorNoEsUnaFila, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const CHAT = "00000000-0000-4000-8000-00000000000c";
const VENTA = "00000000-0000-4000-8000-00000000000d";
const SOLICITUD = "00000000-0000-4000-8000-00000000000e";
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo de prueba" } };
const FILA = { id: VENTA, chat_id: CHAT, buyer_id: COMPRA, seller_id: VENDE, initiated_by: VENDE, terms_snapshot: { title: "Taza" } };
const PERFILES: Record<string, Fila> = {
  [COMPRA]: { nombre: "Ana", es_vendedor: false, seller_type: null, nombre_negocio: null },
  [VENDE]: { nombre: "Luis", es_vendedor: true, seller_type: "business", nombre_negocio: "Barro Vivo" },
};

type Resultado = { success?: boolean; error?: string; code?: string; status?: string };
interface Acciones {
  confirmSale: (id: string) => Promise<Resultado>;
  cancelSale: (id: string, motivo?: string) => Promise<Resultado>;
  respondPurchaseIntent: (entrada: { messageId: string; action: "aceptar" | "rechazar" }) => Promise<Resultado>;
}

interface Base {
  /** La fila que cambia cada UPDATE de la venta, en orden; null si otro la cerro antes. */
  cambia?: Array<Fila | null>;
  rechazo?: { repeated: boolean };
  chats?: Fila[];
  /** Una de las dos bloqueó a la otra. */
  bloqueo?: boolean;
  /** La cuenta de la otra persona está suspendida. */
  suspendida?: boolean;
  fallan?: { campana?: boolean; mensaje?: boolean; perfil?: boolean; solicitud?: boolean; bloqueo?: boolean; cuenta?: boolean; venta?: boolean };
}

/** Las acciones del chat como `quien`, y lo que se escribio con cada cliente. */
async function abrir(quien: string, { cambia = [FILA], rechazo = { repeated: false }, chats = [{ id: CHAT }], bloqueo = false, suspendida = false, fallan = {} }: Base = {}) {
  const pendientes = [...cambia];
  const sesion = crearSupabaseFalso({
    usuario: { id: quien },
    tablas: { chats, profiles: [PERFILES[quien]!], sale_confirmations: [FILA] },
    errores: fallan.venta ? { sale_confirmations: FALLO } : {},
    rpc: {
      responder_intencion_compra: () => ({ status: 200, body: { success: true, status: "rejected", chat_id: CHAT, ...rechazo } }),
      confirmar_venta: () => ({ status: 200, body: { success: true, alreadyConfirmed: false, chat_id: CHAT } }),
    },
    alPedir: ({ metodo, recurso }) => {
      if (recurso === "sale_confirmations" && metodo === "PATCH") {
        const fila = pendientes.shift();
        return fila ? { status: 200, body: fila } : { status: 406, body: errorNoEsUnaFila(0) };
      }
      if (recurso === "profiles" && fallan.perfil) return FALLO;
      if (recurso !== "messages") return undefined;
      if (metodo === "POST") return fallan.mensaje ? FALLO : { status: 201, body: { id: "m1" } };
      return fallan.solicitud ? FALLO : { status: 200, body: [{ autor_id: COMPRA, chat_id: CHAT, intent_snapshot: { title: "Taza" } }] };
    },
  });
  const servicio = crearSupabaseFalso({
    usuario: null,
    tablas: { user_blocks: bloqueo ? [{ blocker_id: VENDE }] : [], profiles: [{ is_hidden: suspendida }] },
    errores: { ...(fallan.campana && { notifications: FALLO }), ...(fallan.bloqueo && { user_blocks: FALLO }), ...(fallan.cuenta && { profiles: FALLO }) },
  });
  const sentry = sentryEspia();
  const acciones = await cargarReal<Acciones>("app/(marketplace)/chat/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/navigation": { redirect: () => assert.fail("redirigio") },
      "next/server": { after: () => undefined },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/wallet/sincronizar": { drenarColaWallet: async () => {} },
      "@/lib/supabase/server": { createClient: async () => sesion.cliente },
      "@/lib/supabase/admin": { createAdminClient: () => servicio.cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: {}, chatReadRateLimit: {} },
    },
  });
  const escrito = (peticiones: typeof sesion.peticiones, tabla: string) =>
    peticiones.filter(({ metodo, recurso }) => metodo === "POST" && recurso === tabla).map(({ cuerpo }) => cuerpo as Fila);
  return {
    acciones, sentry, sesion, servicio,
    confirmo: () => sesion.peticiones.some(({ recurso }) => recurso === "rpc/confirmar_venta"),
    campana: () => escrito(servicio.peticiones, "notifications"),
    mensajes: () => escrito(sesion.peticiones, "messages"),
  };
}

test("quien cierra una venta le avisa a la otra persona, en la campana y en el chat", async () => {
  // La propuso el vendedor: si la cierra él, la cancela; si la cierra quien compra, la rechaza.
  for (const [quien, otra, titulo, enLaCampana, enElChat] of [
    [VENDE, COMPRA, "Venta cancelada", 'Barro Vivo canceló la venta de "Taza".', 'Cancelé la venta de "Taza".'],
    [COMPRA, VENDE, "Venta rechazada", 'Ana rechazó la venta de "Taza".', 'Rechacé la venta de "Taza".'],
  ] as const) {
    const { acciones, campana, mensajes } = await abrir(quien);
    assert.deepEqual(await acciones.cancelSale(VENTA), { success: true });

    assert.equal(campana().length, 1);
    const [aviso] = campana();
    assert.deepEqual([aviso?.user_id, aviso?.tipo, aviso?.titulo, aviso?.mensaje], [otra, "venta_cancelada", titulo, enLaCampana]);
    assert.equal(getNotificationHref("venta_cancelada", aviso?.data as Fila), `/chat/${CHAT}`);

    assert.equal(mensajes().length, 1);
    const [mensaje] = mensajes();
    assert.deepEqual([mensaje?.chat_id, mensaje?.autor_id, mensaje?.texto, mensaje?.es_aviso_automatico], [CHAT, quien, enElChat, true]);
  }
});

test("entre dos personas bloqueadas cualquiera cancela la venta, y a la otra no le llega nada", async () => {
  for (const quien of [VENDE, COMPRA]) {
    const { acciones, campana, mensajes, sentry, servicio } = await abrir(quien, { bloqueo: true });
    assert.deepEqual(await acciones.cancelSale(VENTA), { success: true });
    assert.deepEqual([campana(), mensajes(), sentry.captureException.llamadas], [[], [], []]);
    // Cuenta quién bloqueó a quién en los dos sentidos.
    const pregunta = new URL(servicio.peticiones.find(({ recurso }) => recurso === "user_blocks")?.url ?? "").searchParams;
    assert.deepEqual([pregunta.get("blocker_id"), pregunta.get("blocked_id")], Array(2).fill(`in.(${COMPRA},${VENDE})`));
  }
});

test("con la otra cuenta suspendida se cancela igual, y no le llega nada", async () => {
  for (const [quien, otra] of [[VENDE, COMPRA], [COMPRA, VENDE]] as const) {
    const { acciones, campana, mensajes, sentry, servicio } = await abrir(quien, { suspendida: true });
    assert.deepEqual(await acciones.cancelSale(VENTA), { success: true });
    assert.deepEqual([campana(), mensajes(), sentry.captureException.llamadas], [[], [], []]);
    // Si la suspendida es quien la cierra, para ella el chat sigue abierto y la otra persona sí se entera.
    const cuentas = servicio.peticiones.filter(({ recurso }) => recurso === "profiles").map(({ url }) => new URL(url).searchParams.get("id"));
    assert.deepEqual(cuentas, [`eq.${otra}`]);
  }
});

test("si no se puede saber si el chat está cerrado, la venta se cancela sin escribirle a nadie, y queda anotado", async () => {
  for (const fallan of [{ bloqueo: true }, { cuenta: true }]) {
    const { acciones, campana, mensajes, sentry } = await abrir(VENDE, { fallan });
    assert.deepEqual(await acciones.cancelSale(VENTA), { success: true });
    assert.deepEqual([campana(), mensajes(), sentry.captureException.llamadas.length], [[], [], 1]);
  }
});

test("con un bloqueo la venta ya no se confirma, aunque el botón siga a la vista en un chat abierto", async () => {
  const libre = await abrir(COMPRA);
  assert.equal((await libre.acciones.confirmSale(VENTA)).success, true);
  assert.equal(libre.confirmo(), true);
  for (const [caso, base, error] of [
    ["bloqueadas", { bloqueo: true }, "El chat o el producto ya no está disponible."],
    ["sin saber si lo están", { fallan: { bloqueo: true } }, "No se pudo comprobar el resultado. Reintenta el mismo envío."],
    ["sin saber de quiénes es la venta", { fallan: { venta: true } }, "No se pudo comprobar el resultado. Reintenta el mismo envío."],
  ] as const) {
    const { acciones, confirmo } = await abrir(COMPRA, base);
    assert.equal((await acciones.confirmSale(VENTA)).error, error, caso);
    assert.equal(confirmo(), false, caso);
  }
});

test("si al confirmar no se puede saber si hay un bloqueo, queda anotado; un bloqueo que sí se leyó no es una falla", async () => {
  for (const [base, avisos] of [
    [{ fallan: { bloqueo: true } }, [{ tags: { action: "confirmSale" } }]],
    [{ bloqueo: true }, []],
  ] as const) {
    const { acciones, sentry } = await abrir(COMPRA, base);
    assert.ok((await acciones.confirmSale(VENTA)).error);
    assert.deepEqual(sentry.captureException.llamadas.map(([, contexto]) => contexto), avisos);
  }
});

test("rechazar una solicitud de compra le avisa a quien la mandó, una sola vez", async () => {
  const { acciones, campana, mensajes } = await abrir(VENDE);
  const resultado = await acciones.respondPurchaseIntent({ messageId: SOLICITUD, action: "rechazar" });
  assert.deepEqual([resultado.success, resultado.status], [true, "rejected"]);
  assert.deepEqual(campana().map(({ user_id, tipo, mensaje }) => [user_id, tipo, mensaje]), [
    [COMPRA, "venta_cancelada", 'Barro Vivo rechazó tu solicitud de compra de "Taza".'],
  ]);
  assert.deepEqual(mensajes().map(({ chat_id, texto }) => [chat_id, texto]), [[CHAT, 'Rechacé tu solicitud de compra de "Taza".']]);

  // El segundo toque: la base contesta que ya estaba rechazada.
  const repetida = await abrir(VENDE, { rechazo: { repeated: true } });
  assert.equal((await repetida.acciones.respondPurchaseIntent({ messageId: SOLICITUD, action: "rechazar" })).success, true);
  assert.deepEqual([repetida.campana().length, repetida.mensajes().length], [0, 0]);
});

test("con doble toque solo avisa el que de verdad cerró la venta", async () => {
  const { acciones, campana, mensajes } = await abrir(VENDE, { cambia: [FILA, null] });
  const resultados = await Promise.all([acciones.cancelSale(VENTA), acciones.cancelSale(VENTA)]);
  assert.deepEqual(resultados.map((r) => r.success === true).sort(), [false, true]);
  assert.deepEqual([campana().length, mensajes().length], [1, 1]);
});

test("un aviso que falla no reabre la venta ni se lleva al otro aviso", async () => {
  const sinCampana = await abrir(VENDE, { fallan: { campana: true } });
  assert.deepEqual(await sinCampana.acciones.cancelSale(VENTA), { success: true });
  assert.equal(sinCampana.mensajes().length, 1);
  assert.equal(sinCampana.sentry.captureException.llamadas.length, 1, "alguien tiene que enterarse de que no se aviso");

  const sinMensaje = await abrir(VENDE, { fallan: { mensaje: true } });
  assert.deepEqual(await sinMensaje.acciones.cancelSale(VENTA), { success: true });
  assert.equal(sinMensaje.campana().length, 1);

  // Sin saber cómo se llama quien cierra, el aviso sale igual.
  const sinNombre = await abrir(VENDE, { fallan: { perfil: true } });
  assert.deepEqual(await sinNombre.acciones.cancelSale(VENTA), { success: true });
  assert.equal(sinNombre.campana()[0]?.mensaje, 'Cancelaron la venta de "Taza".');

  const sinSolicitud = await abrir(VENDE, { fallan: { solicitud: true } });
  assert.equal((await sinSolicitud.acciones.respondPurchaseIntent({ messageId: SOLICITUD, action: "rechazar" })).success, true);
  assert.equal(sinSolicitud.sentry.captureException.llamadas.length, 1);
});

test("una venta de antes, sin su chat ni su título, también avisa", async () => {
  const { acciones, campana, mensajes, sesion } = await abrir(VENDE, { cambia: [{ ...FILA, chat_id: null, terms_snapshot: null }] });
  assert.deepEqual(await acciones.cancelSale(VENTA), { success: true });
  assert.equal(campana()[0]?.mensaje, "Barro Vivo canceló la venta.");
  assert.deepEqual(mensajes().map(({ chat_id, texto }) => [chat_id, texto]), [[CHAT, "Cancelé la venta."]]);
  // El chat de la pareja pudo abrirlo cualquiera de las dos.
  const filtro = decodeURIComponent(sesion.peticiones.find(({ recurso }) => recurso === "chats")?.url ?? "");
  assert.ok(filtro.includes(`comprador_id.eq.${COMPRA},vendedor_id.eq.${VENDE}`), filtro);
  assert.ok(filtro.includes(`comprador_id.eq.${VENDE},vendedor_id.eq.${COMPRA}`), filtro);
});
