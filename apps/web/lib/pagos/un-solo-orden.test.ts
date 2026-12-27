/**
 * La entrega se cuenta igual en todas las pantallas: quien compra revisa el producto y da su codigo, quien vende lo
 * teclea y el producto cambia de manos cuando dice Cobrado. Y a quien cobra con tarjeta el formulario de la venta le
 * pide mandarla antes de entregar: despues ya no hay como pagarla asi.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";
import { TEXTO_APARTADO } from "./pantalla-pago";
import type { EstadoOrden, OrdenPagoVista } from "./tipos";

const COMPRADOR = "00000000-0000-4000-8000-00000000000b";
const VENDEDOR = "00000000-0000-4000-8000-00000000000c";
const FECHA = "2099-12-23T02:21:00.000Z";

const legible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/** Que cada paso salga, y en ese orden. */
function enOrden(texto: string, ...pasos: RegExp[]) {
  let desde = 0;
  for (const paso of pasos) {
    const lugar = texto.slice(desde).search(paso);
    assert.notEqual(lugar, -1, `falta ${paso}, o va antes de tiempo: «${texto}»`);
    desde += lugar + 1;
  }
}

/** Lo que haria llevarse el producto, o entregarlo, antes de que se cobre. */
const ANTES_DE_TIEMPO = /producto en la mano|cuando recibes|recibes el producto|código al recibir|al recibir el producto|comprador al entregar/;

async function tarjeta(estado: EstadoOrden, rol: "comprador" | "vendedor") {
  const orden = {
    id: "00000000-0000-4000-8000-000000000001", sale_confirmation_id: "00000000-0000-4000-8000-000000000002",
    buyer_id: COMPRADOR, seller_id: VENDEDOR, estado, clase_plazo: "general", monto_autorizado: 10_000, monto_capturado: 0,
    monto_reembolsado: 0, pagar_antes_de: FECHA, autorizada_at: FECHA, entregar_antes_de: FECHA, cobrada_at: null,
    reclamo_hasta: null, creada_at: FECHA, actualizada_at: FECHA,
  } satisfies OrdenPagoVista;
  const { OrdenPagoCard } = await cargarReal<typeof import("../../components/pagos/orden-pago-card")>("components/pagos/orden-pago-card.tsx", {
    stubs: {
      "@/lib/pagos/flag": { pagosHabilitado: () => true },
      "next/link": { default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/hooks/use-firmas-adjuntos": { useFirmasAdjuntos: () => new Map() },
    },
  });
  return legible(renderToStaticMarkup(createElement(OrdenPagoCard, {
    orden, reclamo: null, disputaDelBanco: false, rol, chatId: "c1", userId: rol === "comprador" ? COMPRADOR : VENDEDOR, onCambio: () => {},
  })));
}

async function botonDePagar() {
  const { BotonPagarAlRecibir } = await cargarReal<typeof import("../../components/pagos/boton-pagar-al-recibir")>("components/pagos/boton-pagar-al-recibir.tsx", {
    stubs: { "next/navigation": { useRouter: () => ({}) }, "@/lib/supabase/client": { createClient: () => ({}) } },
  });
  return legible(renderToStaticMarkup(createElement(BotonPagarAlRecibir, { saleId: "v1", onCambio: () => {} })));
}

/** Lo que se lee con el codigo a la vista. */
async function codigoALaVista() {
  const pintor = pintorDeCliente();
  const { CodigoEntrega } = await cargarReal<typeof import("../../components/pagos/codigo-entrega")>("components/pagos/codigo-entrega.tsx", {
    stubs: {
      react: { ...pintor.react, useMemo: (crear: () => unknown) => crear() },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/lib/pagos/cliente": { crearClientePagos: () => ({ revelarCodigo: async () => ({ ok: true, datos: { codigo: "123456", vence_at: FECHA } }) }) },
    },
  });
  const pantalla = pintor.montar(CodigoEntrega, { ordenId: "o1", alPedirlo: () => {}, onCambio: () => {} });
  await pantalla.tocar("Ya estoy con el vendedor");
  const texto = textoDe(pantalla.arbol());
  assert.match(texto, /123456/);
  return texto;
}

async function alta() {
  const { AltaPagos } = await cargarReal<typeof import("../../app/(marketplace)/vender/pagos/alta-pagos")>("app/(marketplace)/vender/pagos/alta-pagos.tsx", {
    stubs: {
      "@capacitor/core": { Capacitor: {} }, "@capacitor/browser": { Browser: {} },
      "@/lib/supabase/client": { createClient: () => ({}) }, "@/lib/pagos/cliente": { crearClientePagos: () => ({}) },
    },
  });
  return legible(renderToStaticMarkup(createElement(AltaPagos, { volviendoDelProveedor: false })));
}

test("a quien compra, cada pantalla le dice lo mismo: revisa, da tu código y llévatelo cuando diga Cobrado", async () => {
  const pantallas = {
    boton: await botonDePagar(),
    pendiente: await tarjeta("pendiente_pago", "comprador"),
    apartado: await tarjeta("autorizada", "comprador"),
    codigo: await codigoALaVista(),
  };
  for (const [cual, texto] of Object.entries(pantallas)) {
    assert.doesNotMatch(texto, ANTES_DE_TIEMPO, cual);
    enOrden(texto, /[Rr]evisa el producto/, /código/, /[Ll]lévatelo cuando diga Cobrado/);
  }
  assert.match(await tarjeta("captura_pendiente", "comprador"), /Llévate el producto cuando diga Cobrado/);
  assert.doesNotMatch(TEXTO_APARTADO, ANTES_DE_TIEMPO);
  enOrden(TEXTO_APARTADO, /revisas el producto/, /código/);
});

test("a quien vende, igual: revisan el producto, teclea el código y lo entrega cuando vea Cobrado", async () => {
  const apartado = await tarjeta("autorizada", "vendedor");
  enOrden(apartado, /revisa el producto/, /código/, /cuando veas Cobrado/);
  const pantalla = await alta();
  enOrden(pantalla, /revisa el producto/, /código/, /No entregues hasta ver Cobrado/);
  for (const texto of [apartado, pantalla]) assert.doesNotMatch(texto, ANTES_DE_TIEMPO);
  for (const estado of ["pendiente_pago", "autorizada", "captura_pendiente", "captura_fallida"] as const) {
    assert.match(await tarjeta(estado, "vendedor"), /No entregues hasta ver Cobrado/, estado);
  }
});

type Formulario = typeof import("../../app/(marketplace)/chat/[id]/sale-confirmation-form");
const ACTIVA = { habilitado_piloto: true, estado: "activa", puede_cobrar: true };
const COMO_SIEMPRE = "Tras entregar. El comprador confirmará la recepción.";

/** La guia que se lee sobre «Confirmar venta», ya con la respuesta de la base, y cuantas veces se le pregunto. */
async function guiaDelFormulario(i: { bandera?: boolean; cuenta?: object | null; falla?: boolean; soy?: string }) {
  const memoria: unknown[] = [];
  let turno = 0;
  let efectos: Array<() => unknown> = [];
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: { pagos_cuentas_vendedor: i.cuenta ? [{ ...i.cuenta }] : [] },
    errores: i.falla ? { pagos_cuentas_vendedor: { status: 500, body: { message: "sin servicio" } } } : {},
  });
  const casilla = (inicial: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = inicial();
    return n;
  };
  const { SaleConfirmationForm } = await cargarReal<Formulario>("app/(marketplace)/chat/[id]/sale-confirmation-form.tsx", {
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = casilla(() => (typeof inicial === "function" ? inicial() : inicial));
          return [memoria[n], (valor: unknown) => { memoria[n] = valor; }];
        },
        useRef: (inicial: unknown) => memoria[casilla(() => ({ current: inicial }))],
        useEffect: (efecto: () => unknown) => void efectos.push(efecto),
      },
      "@/lib/chat/proponer-venta": { proponerVenta: async () => ({}) },
      sonner: {},
      "./sale-confirmation-form.module.css": { default: {} },
      "@/lib/pagos/flag": { pagosHabilitado: () => i.bandera ?? true },
      "@/lib/supabase/client": { createClient: () => cliente },
    },
  });
  const pintar = () => {
    turno = 0;
    efectos = [];
    return SaleConfirmationForm({
      chatId: "c1", currentUserId: i.soy ?? VENDEDOR, productRevision: 0, onClose: () => {},
      product: { id: "p1", titulo: "Silla", precio: 100, modo_precio: "fijo", precio_negociable: false, imagen_principal: null, creador_id: VENDEDOR, estatus: "disponible", is_hidden: false },
    });
  };
  const guia = () => /id="sale-form-guidance"[^>]*>([^<]*)</.exec(renderToStaticMarkup(pintar()))?.[1];
  const alAbrir = guia();
  for (const efecto of efectos) efecto();
  await new Promise((listo) => setTimeout(listo, 20));
  return { alAbrir, guia: guia(), peticiones };
}

test("a quien cobra con tarjeta, el formulario de la venta le pide mandarla antes de entregar", async () => {
  const { alAbrir, guia, peticiones } = await guiaDelFormulario({ cuenta: ACTIVA });
  assert.equal(alAbrir, COMO_SIEMPRE, "mientras no se sabe, como siempre");
  assert.match(guia ?? "", /^Antes de entregar/);
  assert.doesNotMatch(guia ?? "", /Tras entregar/);
  assert.match(guia ?? "", /tarjeta/);
  assert.equal(peticiones.length, 1);
  assert.match(peticiones[0]?.url ?? "", new RegExp(`pagos_cuentas_vendedor\\?.*user_id=eq\\.${VENDEDOR}`));
});

test("a los demás el formulario les dice lo de siempre", async () => {
  const casos: Array<[string, Parameters<typeof guiaDelFormulario>[0], number]> = [
    ["los pagos apagados", { bandera: false, cuenta: ACTIVA }, 0],
    ["sin cuenta de cobro", { cuenta: null }, 1],
    ["fuera del piloto", { cuenta: { ...ACTIVA, habilitado_piloto: false } }, 1],
    ["sin terminar su alta", { cuenta: { ...ACTIVA, estado: "pendiente", puede_cobrar: false } }, 1],
    ["cobros en pausa", { cuenta: { ...ACTIVA, estado: "suspendida" } }, 1],
    ["sin permiso del proveedor para cobrar", { cuenta: { ...ACTIVA, puede_cobrar: false } }, 1],
    ["no se pudo saber", { cuenta: ACTIVA, falla: true }, 1],
  ];
  for (const [caso, entrada, veces] of casos) {
    const { guia, peticiones } = await guiaDelFormulario(entrada);
    assert.equal(guia, COMO_SIEMPRE, caso);
    assert.equal(peticiones.length, veces, caso);
  }
  const compra = await guiaDelFormulario({ cuenta: ACTIVA, soy: COMPRADOR });
  assert.equal(compra.guia, "Tras recibir. El vendedor confirmará la entrega.");
  assert.deepEqual(compra.peticiones, [], "quien compra no pregunta por la cuenta de cobro de nadie");
});
