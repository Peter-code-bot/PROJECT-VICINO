/**
 * Lo que se lee en la tarjeta de la orden y en la del reclamo: solo lo que ya es cierto, sin puntos dobles
 * y con las fotos del reclamo a la vista de las dos partes.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import type { EstadoOrden, OrdenPagoVista, ReclamoVista } from "../../lib/pagos/tipos";

type Modulo = typeof import("./orden-pago-card");

const COMPRADOR = "00000000-0000-4000-8000-00000000000b";
const VENDEDOR = "00000000-0000-4000-8000-00000000000c";
const FOTO = "c1/00000000-0000-4000-8000-00000000000b/foto.webp";
const FECHA = "2099-12-23T02:21:00.000Z";

function orden(extra: Partial<OrdenPagoVista> = {}): OrdenPagoVista {
  return {
    id: "00000000-0000-4000-8000-000000000001", sale_confirmation_id: "00000000-0000-4000-8000-000000000002",
    buyer_id: COMPRADOR, seller_id: VENDEDOR, estado: "cobrada", clase_plazo: "general",
    monto_autorizado: 10_000, monto_capturado: 10_000, monto_reembolsado: 0,
    pagar_antes_de: FECHA, autorizada_at: FECHA, entregar_antes_de: FECHA, cobrada_at: FECHA, reclamo_hasta: FECHA,
    creada_at: FECHA, actualizada_at: FECHA, ...extra,
  };
}

function reclamo(extra: Partial<ReclamoVista> = {}): ReclamoVista {
  return {
    id: "00000000-0000-4000-8000-000000000003", orden_id: "00000000-0000-4000-8000-000000000001", motivo: "danado",
    descripcion: "Llegó rota del asa.", evidencia: null, respuesta: null, respondido_at: null, responder_hasta: FECHA,
    estado: "abierto", resultado: null, monto_reembolso: null, abierto_at: FECHA, resuelto_at: null, ...extra,
  };
}

/** Las rutas de fotos que se pidieron para firmar en la ultima pintada. */
let pedidas: string[] = [];

async function pintar(i: { orden: OrdenPagoVista; reclamo?: ReclamoVista | null; disputaDelBanco?: boolean; rol?: "comprador" | "vendedor"; chatCerrado?: boolean; firmas?: Array<[string, string]> }) {
  pedidas = [];
  const { OrdenPagoCard } = await cargarReal<Modulo>("components/pagos/orden-pago-card.tsx", {
    stubs: {
      "@/lib/pagos/flag": { pagosHabilitado: () => true },
      "next/link": { default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/hooks/use-firmas-adjuntos": {
        useFirmasAdjuntos: (_cliente: unknown, rutas: string[]) => {
          pedidas.push(...rutas);
          return new Map(i.firmas ?? []);
        },
      },
    },
  });
  const html = renderToStaticMarkup(createElement(OrdenPagoCard, {
    orden: i.orden, reclamo: i.reclamo ?? null, disputaDelBanco: i.disputaDelBanco ?? false, rol: i.rol ?? "comprador", chatId: "c1", userId: COMPRADOR, chatCerrado: i.chatCerrado, onCambio: () => {},
  }));
  return { html, texto: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
}

test("una fecha al final de la frase termina en un solo punto", async () => {
  const casos: Array<[string, Parameters<typeof pintar>[0]]> = [
    ["se cancela si no se paga", { orden: orden({ estado: "pendiente_pago" }) }],
    ["se libera si no hay entrega", { orden: orden({ estado: "autorizada" }) }],
    ["se puede reportar", { orden: orden() }],
    ["el vendedor puede responder", { orden: orden({ estado: "en_disputa" }), reclamo: reclamo() }],
  ];
  for (const [caso, entrada] of casos) {
    const { html } = await pintar(entrada);
    const fechas = [...html.matchAll(/<time[^>]*>([^<]+)<\/time>(\.?)/g)].map(([, dentro, fuera]) => `${dentro}${fuera}`);
    assert.equal(fechas.length, 1, caso);
    assert.match(fechas[0] ?? "", /[^.]\.$/, `${caso}: ${fechas[0]}`);
  }
});

test("el resultado de un reclamo dice lo que se decidio, no un movimiento que aun no pasa", async () => {
  const resuelto = { estado: "resuelto", resuelto_at: FECHA } as const;
  for (const resultado of ["anular", "capturar", "reembolso_total", "reembolso_parcial", "sin_efecto"]) {
    const { texto } = await pintar({ orden: orden({ estado: "en_disputa" }), reclamo: reclamo({ ...resuelto, resultado, monto_reembolso: 5_000 }) });
    assert.match(texto, /Decisión: /, resultado);
    assert.doesNotMatch(texto, /Se reembols|Se liberó|Se cobró/, resultado);
  }
  const parcial = await pintar({ orden: orden({ estado: "en_disputa" }), reclamo: reclamo({ ...resuelto, resultado: "reembolso_parcial", monto_reembolso: 5_000 }) });
  assert.match(parcial.texto, /\$50\.00/);
});

test("si regresó otra cantidad que la decidida, el reclamo dice cuánto regresó; si aún no se mueve el dinero, solo lo decidido", async () => {
  const parcial = { estado: "resuelto", resuelto_at: FECHA, resultado: "reembolso_parcial", monto_reembolso: 5_000 } as const;
  const total = { ...parcial, resultado: "reembolso_total", monto_reembolso: 10_000 };
  const casos: Array<[que: string, Partial<OrdenPagoVista>, Partial<ReclamoVista>, regreso: string | null]> = [
    ["salió menos", { estado: "cobrada", monto_reembolsado: 3_000 }, parcial, "$30.00"],
    ["una disputa regresó el resto", { estado: "reembolsada", monto_reembolsado: 10_000 }, parcial, "$100.00"],
    ["era todo y salió menos", { estado: "cobrada", monto_reembolsado: 4_000 }, total, "$40.00"],
    ["salió lo decidido", { estado: "cobrada", monto_reembolsado: 5_000 }, parcial, null],
    ["salió todo", { estado: "reembolsada", monto_reembolsado: 10_000 }, total, null],
    // Lo que faltaba era menos que todo: aun así regresó completo.
    ["salió lo que faltaba", { estado: "reembolsada", monto_reembolsado: 10_000 }, { ...total, monto_reembolso: 7_000 }, null],
    ["sigue en revisión", { estado: "en_disputa", monto_reembolsado: 2_000 }, parcial, null],
    ["no se sabe de ninguno", { estado: "cobrada", monto_reembolsado: 0 }, parcial, null],
    ["no se decidió devolver", { estado: "cobrada", monto_reembolsado: 2_000 }, { ...parcial, resultado: "sin_efecto", monto_reembolso: null }, null],
  ];
  for (const rol of ["comprador", "vendedor"] as const) {
    for (const [que, deLaOrden, delReclamo, regreso] of casos) {
      const { texto } = await pintar({ orden: orden(deLaOrden), reclamo: reclamo(delReclamo), rol });
      assert.equal(/En total regresaron (\$[\d.,]+\d)\./.exec(texto)?.[1] ?? null, regreso, `${rol}: ${que}`);
      if (delReclamo.resultado === "reembolso_parcial") assert.match(texto, /Decisión: reembolso parcial\. Monto: \$50\.00\./, que);
    }
  }
});

test("un reembolso parcial se da por hecho solo cuando el procesador lo confirmo", async () => {
  for (const rol of ["comprador", "vendedor"] as const) {
    assert.doesNotMatch((await pintar({ orden: orden(), rol })).texto, /Se reembolsaron/, rol);
    // Un reembolso hecho desde el panel del procesador deja la orden en revision: tambien se dice cuanto.
    for (const estado of ["cobrada", "en_disputa"] as const) {
      assert.match((await pintar({ orden: orden({ estado, monto_reembolsado: 5_000 }), rol })).texto, /Se reembolsaron \$50\.00/, `${rol} ${estado}`);
    }
  }
});

test("una orden cancelada o vencida no cobro nada, y quien compra sabe que el banco suelta lo que aparto", async () => {
  for (const estado of ["cancelada", "expirada"] as const) {
    const cerrada = orden({ estado, monto_capturado: 0 });
    assert.match((await pintar({ orden: cerrada })).texto, /No se cobró nada\. Si tu banco apartó el monto, lo libera\./, estado);
    const vendedor = await pintar({ orden: cerrada, rol: "vendedor" });
    assert.match(vendedor.texto, /No se cobró nada\./, estado);
    assert.doesNotMatch(vendedor.texto, /tu banco/, estado);
  }
});

test("si alguien cobro desde el panel del procesador una orden ya cerrada, no dice que no se cobro nada", async () => {
  // La base anota el cobro y pide el reembolso, pero la orden sigue cancelada o vencida.
  for (const estado of ["cancelada", "expirada"] as const) {
    for (const rol of ["comprador", "vendedor"] as const) {
      const cobrada = await pintar({ orden: orden({ estado }), rol });
      assert.match(cobrada.texto, /Se cobraron \$100\.00 con la orden ya cerrada\. .*reembolsando/, `${estado} ${rol}`);
      const devuelta = await pintar({ orden: orden({ estado, monto_reembolsado: 10_000 }), rol });
      assert.match(devuelta.texto, /Se reembolsaron \$100\.00\./, `${estado} ${rol}`);
      for (const { texto } of [cobrada, devuelta]) assert.doesNotMatch(texto, /No se cobró nada/, `${estado} ${rol}`);
      assert.doesNotMatch(devuelta.texto, /reembolsando/, `${estado} ${rol}`);
    }
  }
});

test("con el chat cerrado se puede cancelar un pago sin empezar, no empezarlo; lo que ya esta apartado sigue igual", async () => {
  const pendiente = orden({ estado: "pendiente_pago" });
  assert.match((await pintar({ orden: pendiente })).texto, /Pagar ahora/);
  const cerrado = await pintar({ orden: pendiente, chatCerrado: true });
  assert.doesNotMatch(cerrado.texto, /Pagar ahora/, "el banco apartaria el monto de una entrega que ya no pueden acordar");
  assert.match(cerrado.texto, /Cancelar pago/);
  for (const estado of ["autorizada", "cobrada"] as const) {
    for (const rol of ["comprador", "vendedor"] as const) {
      const [abierto, sinChat] = await Promise.all([false, true].map((chatCerrado) => pintar({ orden: orden({ estado }), rol, chatCerrado })));
      assert.equal(sinChat?.texto, abierto?.texto, `${estado} ${rol}`);
    }
  }
});

test("si la revision la abrio el banco, quien vende sabe que se contesta en Stripe y quien compra, que la lleva su banco", async () => {
  const enDisputa = { orden: orden({ estado: "en_disputa" }), disputaDelBanco: true };
  const vendedor = await pintar({ ...enDisputa, rol: "vendedor" });
  assert.match(vendedor.texto, /El banco del comprador abrió una disputa.*panel de Stripe antes de la fecha límite que marca ahí.*Stripe cobra una tarifa por ella/);
  const enlace = /<a [^>]*href="https:\/\/connect\.stripe\.com\/express_login"[^>]*>/.exec(vendedor.html)?.[0] ?? "";
  assert.match(enlace, /target="_blank"/);
  assert.match(enlace, /rel="noopener noreferrer"/);
  assert.match(enlace, /min-h-12/, "se toca con el dedo");
  const comprador = await pintar(enDisputa);
  assert.match(comprador.texto, /Tu banco está revisando la disputa/);
  assert.doesNotMatch(comprador.texto, /Stripe|tarifa/, "lo que contesta quien vende no le toca");
  assert.doesNotMatch(comprador.html, /<a /);
  for (const { html, texto } of [vendedor, comprador]) {
    assert.doesNotMatch(texto, /Este pago está en revisión/);
    assert.doesNotMatch(html, /<time/, "la fecha límite la tiene Stripe, no VICINO");
    assert.deepEqual(texto.match(/\$[\d.,]+/g), ["$100.00"], "solo el monto del pago");
  }
  assert.match((await pintar({ ...enDisputa, orden: orden({ estado: "en_disputa", monto_reembolsado: 5_000 }) })).texto, /Se reembolsaron \$50\.00/);
  // Ya cerrada, la disputa no se vuelve a contar.
  assert.doesNotMatch((await pintar({ ...enDisputa, orden: orden({ estado: "cobrada" }), rol: "vendedor" })).texto, /disputa/);
});

test("en revision no dice quien revisa: puede ser un reclamo o el banco", async () => {
  for (const rol of ["comprador", "vendedor"] as const) {
    const { texto } = await pintar({ orden: orden({ estado: "en_disputa" satisfies EstadoOrden }), rol });
    assert.match(texto, /Este pago está en revisión/, rol);
    assert.doesNotMatch(texto, /admin/, rol);
  }
});

test("las dos partes ven las fotos del reclamo", async () => {
  const conFoto = reclamo({ evidencia: [FOTO] });
  for (const rol of ["comprador", "vendedor"] as const) {
    const { html } = await pintar({ orden: orden({ estado: "en_disputa" }), reclamo: conFoto, rol, firmas: [[FOTO, "https://staging.example/firmada"]] });
    assert.deepEqual(pedidas, [FOTO], rol);
    assert.match(html, /<img[^>]+src="https:\/\/staging\.example\/firmada"/, rol);
  }
  // Mientras no hay firma, o si el archivo ya no esta, se ve el hueco y no una imagen rota.
  const sinFirma = await pintar({ orden: orden({ estado: "en_disputa" }), reclamo: conFoto });
  assert.match(sinFirma.html, /Foto no disponible/);
  assert.doesNotMatch(sinFirma.html, /<img/);
});

test("un reclamo sin fotos no pide firmas", async () => {
  for (const evidencia of [null, []]) {
    const { html } = await pintar({ orden: orden({ estado: "en_disputa" }), reclamo: reclamo({ evidencia }) });
    assert.deepEqual(pedidas, []);
    assert.doesNotMatch(html, /Foto no disponible/);
  }
});
