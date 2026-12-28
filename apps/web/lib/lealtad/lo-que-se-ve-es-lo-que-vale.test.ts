/**
 * Cupones y tarjeta de lealtad: lo que dice la pantalla es lo que vale.
 *
 * Subir la meta de un programa no le sube el premio a quien ya tenía tarjeta: la
 * base le cobra la meta que aceptó. El detalle contaba con la meta nueva y decía
 * «8 de 10 sellos» junto a «¡Lista!». Un cupón vencido ya no sale en las
 * publicaciones, pero en la lista de quien vende seguía «Activo».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { createCouponSchema } from "@vicino/shared";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { partesEnPuebla } from "../comunidades/eventos/hora-puebla";

const TARJETA = "40000000-0000-4000-8000-000000000001";
const NADA = () => null;
const sesion = { auth: { getUser: async () => ({ data: { user: { id: "40000000-0000-4000-8000-00000000000a" } } }) } };
const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

async function detalle(sellos: number, meta: { vigente: number; aceptada: number }) {
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/tarjetas/[id]/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => sesion },
      "@/lib/wallet/config": { disponibilidadWallet: () => ({ apple: false, google: false }) },
      "./acciones-tarjeta": { AccionesTarjeta: NADA },
      "@/lib/lealtad/datos": {
        miTarjeta: async () => ({
          membership: { id: TARJETA, public_id: "VIC-1", status: "activa", sellos_disponibles: sellos, premios_canjeados: 0 },
          program: { nombre: "Club", premio: "Café gratis", meta_sellos: meta.vigente, condiciones: null, color: "#1F5A4E", plantilla: "clasica", status: "activo" },
          negocio: { id: "n1", nombre: "Panadería" }, cliente: { nombre: "Ana" },
          canje_pendiente: null, eventos: [], pases: [], meta_canje: Math.min(meta.vigente, meta.aceptada),
        }),
      },
    },
  });
  return renderToStaticMarkup(await Pagina({ params: Promise.resolve({ id: TARJETA }) }));
}

test("si el negocio subió la meta, la tarjeta cuenta con la que esa persona aceptó", async () => {
  const lista = await detalle(8, { vigente: 10, aceptada: 8 });
  assert.match(texto(lista), /8 de 8 sellos ¡Lista! Canjea Café gratis/);
  assert.match(lista, /aria-label="Tarjeta de Panadería: 8 de 8 sellos"/);
  assert.doesNotMatch(texto(lista), /de 10/);
  assert.match(texto(await detalle(5, { vigente: 10, aceptada: 8 })), /5 de 8 sellos Te faltan 3 sellos/);
});

test("si no la cambió, o la bajó, cuenta con la vigente", async () => {
  assert.match(texto(await detalle(5, { vigente: 10, aceptada: 10 })), /5 de 10 sellos Te faltan 5 sellos/);
  assert.match(texto(await detalle(5, { vigente: 6, aceptada: 10 })), /5 de 6 sellos Te falta 1 sello/);
});

/** «Mis tarjetas» leida como la manda la base: `null` es la base de antes, que no traia la meta que se cobra. */
async function lista(vigente: number, metaCanje: number | null) {
  const fila = {
    id: TARJETA, public_id: "VIC-1", status: "activa", sellos_disponibles: 5, sellos_totales: 5, premios_canjeados: 0, created_at: "2026-12-01T00:00:00+00:00",
    ...(metaCanje === null ? {} : { meta_canje: metaCanje }),
    program: { id: TARJETA, nombre: "Club", premio: "Café gratis", meta_sellos: vigente, color: "#1F5A4E", plantilla: "clasica", status: "activo" },
    negocio: { id: TARJETA, nombre: "Panadería", foto: null },
  };
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/(marketplace)/tarjetas/page.tsx", {
    stubs: { "@/lib/supabase/server": { createClient: async () => ({ ...sesion, rpc: async () => ({ data: [fila], error: null }) }) } },
  });
  return renderToStaticMarkup(await Pagina());
}

test("«Mis tarjetas» cuenta con la misma meta que el detalle; si la base no la manda, con la vigente", async () => {
  assert.match(await lista(10, 8), /aria-label="Tarjeta de Panadería: 5 de 8 sellos"/);
  assert.match(await lista(6, 6), /aria-label="Tarjeta de Panadería: 5 de 6 sellos"/);
  assert.match(await lista(10, null), /aria-label="Tarjeta de Panadería: 5 de 10 sellos"/);
});

const HOY = partesEnPuebla(new Date().toISOString()).fecha;
const diaRelativo = (dias: number) => new Date(Date.parse(`${HOY}T00:00:00Z`) + dias * 86_400_000).toISOString();

/** «Mis cupones» con lo que conteste la base: su texto y cuantos fallos llegaron a Sentry. */
async function misCupones(respuesta: { data: object[] | null; error: object | null }) {
  const sentry = sentryEspia();
  const lectura = { select: () => lectura, eq: () => lectura, order: async () => respuesta };
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/cupones/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => ({ ...sesion, from: () => lectura }) },
      "./coupon-actions": { CouponActions: NADA },
      "@sentry/nextjs": sentry,
      "@/components/shared/catalog-query-state": { CatalogQueryState: ({ section }: { section: string }) => `No cargaron ${section}` },
    },
  });
  return { texto: texto(renderToStaticMarkup(await Pagina())), reportes: sentry.captureException.llamadas.length };
}

async function etiqueta(cupon: { activo: boolean | null; fecha_expiracion: string | null }) {
  const fila = { id: "c1", codigo: "PAN10", tipo_descuento: "porcentaje", valor: 10, usos_maximos: null, usos_actuales: 0, ...cupon };
  return (await misCupones({ data: [fila], error: null })).texto.match(/PAN10 (\S+)/)?.[1];
}

test("si los cupones no cargan se dice, y solo sin cupones se invita a crear uno", async () => {
  const caida = await misCupones({ data: null, error: { code: "57014", message: "statement timeout" } });
  assert.match(caida.texto, /No cargaron tus cupones/);
  assert.doesNotMatch(caida.texto, /Sin cupones/);
  assert.equal(caida.reportes, 1);
  const vacia = await misCupones({ data: [], error: null });
  assert.match(vacia.texto, /Sin cupones/);
  assert.equal(vacia.reportes, 0);
});

test("un cupón vencido lo dice, y el de hoy sigue activo todo el día", async () => {
  assert.equal(await etiqueta({ activo: true, fecha_expiracion: diaRelativo(-1) }), "Vencido");
  assert.equal(await etiqueta({ activo: true, fecha_expiracion: diaRelativo(0) }), "Activo");
  assert.equal(await etiqueta({ activo: true, fecha_expiracion: null }), "Activo");
  assert.equal(await etiqueta({ activo: false, fecha_expiracion: diaRelativo(5) }), "Inactivo");
  assert.equal(await etiqueta({ activo: null, fecha_expiracion: null }), "Inactivo");
});

test("un descuento en porcentaje no pasa de 100; en pesos no hay tope", () => {
  const cupon = (tipo_descuento: string, valor: number) => createCouponSchema.safeParse({ codigo: "PAN10", tipo_descuento, valor });
  assert.equal(cupon("porcentaje", 100).success, true);
  assert.equal(cupon("monto_fijo", 500).success, true);
  const pasado = cupon("porcentaje", 101);
  assert.equal(pasado.error?.issues[0]?.message, "El porcentaje no puede pasar de 100");
});
