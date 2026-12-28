/**
 * Lo que el resumen le enseña a quien vende cuando alguien espera respuesta.
 *
 * El panel solo traía totales: un mensaje de un cliente, una venta sin confirmar o
 * una cita de hoy no aparecían ahí, y el menú tampoco llevaba al chat ni a las
 * citas. Se carga la página real. TZ=UTC reproduce el servidor de producción.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

process.env.TZ = "UTC";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const PERFIL = { trust_level: "nuevo", trust_points: 0, average_rating: 0, reviews_count: 0, total_sales: 0 };
/** Las 14:00 del 22 de diciembre en Puebla. */
const AHORA = "2026-12-22T20:00:00Z";
const CAIDA: RespuestaFalsa = { status: 500, body: { code: "57014", message: "statement timeout", details: null, hint: null } };

interface Tienda {
  perfil?: Fila;
  chats?: Fila[];
  porConfirmar?: Fila[];
  completadas?: Fila[];
  citas?: Fila[];
  errores?: Record<string, RespuestaFalsa>;
  ahora?: string;
}

async function resumen({ perfil = PERFIL, chats = [], porConfirmar = [], completadas = [], citas = [], errores, ahora = AHORA }: Tienda = {}) {
  mock.timers.enable({ apis: ["Date"], now: new Date(ahora) });
  try {
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: VENDEDOR,
      tablas: {
        profiles: [perfil],
        chats,
        appointments: citas,
        sale_confirmations: (url) => (url.searchParams.get("status") === "eq.pending_confirmation" ? porConfirmar : completadas),
      },
      errores,
    });
    const sentry = sentryEspia();
    const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/page.tsx", {
      stubs: {
        "@sentry/nextjs": sentry,
        "next/headers": { cookies: async () => ({ get: () => undefined }) },
        "next/navigation": { redirect: espia(), useRouter: () => ({}) },
        "@/lib/supabase/server": { createClient: async () => cliente },
      },
    });
    const html = renderToStaticMarkup(await Pagina());
    /** Los filtros con que se pidió una tabla; con `estatus`, los de la petición que pide ese. */
    const pedido = (tabla: string, columna: string, estatus?: string) =>
      peticiones
        .filter(({ recurso }) => recurso === tabla)
        .map(({ url }) => new URL(url).searchParams)
        .filter((filtros) => !estatus || filtros.get("status") === `eq.${estatus}`)
        .map((filtros) => filtros.get(columna))
        .find(Boolean);
    const reportes = sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { surface?: string }).surface);
    return { html, pedido, reportes };
  } finally {
    mock.timers.reset();
  }
}

const cita = (id: string, dia: string, desde: string, hasta: string): Fila =>
  ({ id, appointment_date: dia, appointment_start: desde, appointment_end: hasta });

test("sin nada pendiente, el bloque no aparece", async () => {
  assert.doesNotMatch((await resumen()).html, /Te esperan/);
});

test("los mensajes sin leer de sus clientes llevan al chat", async () => {
  const uno = await resumen({ chats: [{ id: "c1" }] });
  assert.match(uno.html, /Te esperan/);
  assert.match(uno.html, /href="\/chat"[^>]*>.*Una conversación con mensajes nuevos/);
  assert.match((await resumen({ chats: [{ id: "c1" }, { id: "c2" }] })).html, /2 conversaciones con mensajes nuevos/);
  // Solo donde vende, sin contar las que quitó de su lista: ahí no las encontraría.
  assert.deepEqual(
    [uno.pedido("chats", "vendedor_id"), uno.pedido("chats", "no_leidos_vendedor"), uno.pedido("chats", "oculto_para_vendedor")],
    [`eq.${VENDEDOR.id}`, "gt.0", "not.is.true"],
  );
});

test("una venta que falta confirmar abre su chat; varias, la lista de ventas", async () => {
  const una = await resumen({ porConfirmar: [{ id: "v1", chat_id: "chat-9" }] });
  assert.match(una.html, /href="\/chat\/chat-9"[^>]*>.*Una venta por confirmar/);
  const pedida = (columna: string) => una.pedido("sale_confirmations", columna, "pending_confirmation");
  assert.equal(pedida("seller_id"), `eq.${VENDEDOR.id}`, "sus compras no son ventas suyas");
  assert.equal(pedida("seller_confirmed"), "not.is.true", "la que espera al comprador no es pendiente suyo");
  const dos = await resumen({ porConfirmar: [{ id: "v1", chat_id: "chat-9" }, { id: "v2", chat_id: "chat-8" }] });
  assert.match(dos.html, /href="\/seller\/ventas"[^>]*>.*2 ventas por confirmar/);
  assert.match((await resumen({ porConfirmar: [{ id: "v1", chat_id: null }] })).html, /href="\/seller\/ventas"[^>]*>.*Una venta por confirmar/);
});

test("la próxima cita dice cuándo es, con la hora de Puebla", async () => {
  const hoy = await resumen({ citas: [cita("a1", "2026-12-22", "16:00:00", "17:00:00")] });
  assert.match(hoy.html, /href="\/citas\/a1"[^>]*>.*Cita hoy a las 4:00 p\.m\./);
  assert.deepEqual([hoy.pedido("appointments", "seller_id"), hoy.pedido("appointments", "status")], [`eq.${VENDEDOR.id}`, "eq.confirmed"]);

  assert.match((await resumen({ citas: [cita("a1", "2026-12-23", "09:30:00", "10:00:00")] })).html, /Cita mañana a las 9:30 a\.m\./);
  assert.match((await resumen({ citas: [cita("a1", "2026-12-28", "12:00:00", "13:00:00")] })).html, /Cita el 28\/12 a las 12:00 p\.m\./);

  const dos = await resumen({ citas: [cita("a1", "2026-12-22", "16:00:00", "17:00:00"), cita("a2", "2026-12-24", "10:00:00", "11:00:00")] });
  assert.match(dos.html, /href="\/citas"[^>]*>.*2 citas próximas: la primera, hoy a las 4:00 p\.m\./);
});

test("una cita que ya terminó no cuenta, y la que cruza la medianoche sigue en pie", async () => {
  assert.doesNotMatch((await resumen({ citas: [cita("a1", "2026-12-22", "10:00:00", "11:00:00")] })).html, /Te esperan/);
  const cruza = await resumen({ citas: [cita("a1", "2026-12-21", "23:30:00", "15:00:00")] });
  assert.match(cruza.html, /Cita el 21\/12 a las 11:30 p\.m\./);
  assert.equal(cruza.pedido("appointments", "appointment_date"), "gte.2026-12-21", "se piden desde ayer");
});

test("de noche en Puebla, cuando el servidor ya va en el día siguiente, hoy sigue siendo hoy", async () => {
  const noche = "2026-12-23T03:00:00Z"; // 9 p.m. del 22 en Puebla
  const hoy = await resumen({ ahora: noche, citas: [cita("a1", "2026-12-22", "22:00:00", "23:00:00")] });
  assert.match(hoy.html, /Cita hoy a las 10:00 p\.m\./);
  assert.equal(hoy.pedido("appointments", "appointment_date"), "gte.2026-12-21");
  assert.match((await resumen({ ahora: noche, citas: [cita("a1", "2026-12-23", "09:00:00", "10:00:00")] })).html, /Cita mañana a las 9:00 a\.m\./);
});

test("si no se puede leer lo que espera, lo dice ahí y el resto del panel sigue", async () => {
  for (const tabla of ["chats", "appointments"]) {
    const { html, reportes } = await resumen({ errores: { [tabla]: CAIDA } });
    assert.match(html, /No pudimos cargar lo que te espera/);
    assert.match(html, /Mes Actual/);
    assert.deepEqual(reportes, ["seller-te-esperan"]);
  }
});

test("un fallo en las cifras del panel sigue siendo un fallo: no se enseñan ceros", async () => {
  await assert.rejects(resumen({ errores: { sale_confirmations: CAIDA } }), { code: "57014" });
});

test("sin reseñas no enseña un cero como calificación", async () => {
  const { html } = await resumen();
  assert.doesNotMatch(html, />0\.0</);
  assert.match(html, /Aún sin reseñas/);
  const con = await resumen({ perfil: { ...PERFIL, average_rating: 4.5, reviews_count: 2 } });
  assert.match(con.html, />4\.5</);
  assert.doesNotMatch(con.html, /Aún sin reseñas/);
  // La base promedia también las que recibió al comprar.
  assert.match(con.html, /Reseñas que has recibido/);
  assert.doesNotMatch(con.html, /opinan tus compradores/);
});

test("las ventas sin calificar se cuentan en singular y en plural", async () => {
  const venta = (id: string): Fila => ({ id, precio_acordado: 100 });
  assert.match((await resumen()).html, /Estás al día con tus calificaciones/);
  assert.match((await resumen({ completadas: [venta("v1")] })).html, /Tienes una venta sin calificar\./);
  assert.match((await resumen({ completadas: [venta("v1"), venta("v2")] })).html, /Tienes 2 ventas sin calificar\./);
});

test("no promete beneficios que la app no da", async () => {
  assert.doesNotMatch((await resumen()).html, /beneficio/i);
});

test("explica cómo se ganan los puntos", async () => {
  const { html } = await resumen();
  const filas = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, fila]) => fila!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  assert.deepEqual(filas, [
    "Completas una venta +10",
    "Tu comprador te da 5 estrellas +5",
    "Tu comprador te da 4 estrellas +3",
    "Tu comprador te da 3 estrellas +1",
    "Tu comprador te da 1 estrella −2",
    "Calificas a tu comprador +2",
    "Verificas tu identidad +30",
    "Cancelas una venta por confirmar −5",
  ]);
  assert.match(html, /<summary[^>]*>¿Cómo gano puntos\?<svg[^>]*group-open:rotate-180/, "se nota que se abre");
  assert.match(html, /href="\/seller\/verificacion"/);
});

test("el menú de la tienda lleva a mensajes, a citas y a la tienda como la ven los demás", async () => {
  const enlaces = async (archivo: string, exporta: string, props: object, abierto: boolean) => {
    const modulo = await cargarReal<Record<string, (p: object) => unknown>>(archivo, {
      stubs: {
        react: { useState: () => [abierto, espia()], useEffect: espia() },
        "next/navigation": { usePathname: () => "/seller" },
        "@/hooks/use-body-scroll-lock": { useBodyScrollLock: espia() },
        glisse: { Button: () => null },
      },
    });
    const vistos: string[] = [];
    const recorrer = (nodo: unknown): void => {
      if (Array.isArray(nodo)) return nodo.forEach(recorrer);
      if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return;
      const { props: suyas } = nodo as { props: { href?: string; children?: unknown } };
      if (suyas.href) vistos.push(`${textoDe(nodo).trim()} ${suyas.href}`);
      recorrer(suyas.children);
    };
    recorrer(modulo[exporta]!(props));
    return vistos;
  };
  const escritorio = await enlaces("components/layout/seller-sidebar.tsx", "SellerSidebar", { vendedorId: "v-1" }, false);
  const telefono = await enlaces("components/layout/seller-mobile-drawer.tsx", "SellerMobileDrawer", { storeName: "Pan", vendedorId: "v-1" }, true);
  for (const menu of [escritorio, telefono]) {
    for (const enlace of ["Mensajes /chat", "Citas /citas", "Ver mi tienda /vendedor/v-1", "Configuración /configuracion"]) {
      assert.ok(menu.includes(enlace), `falta «${enlace}» en ${menu.join(" · ")}`);
    }
  }
});
