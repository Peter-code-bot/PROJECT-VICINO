/**
 * La pagina /pagar/[orden] al volver del banco: el secreto del pago no se queda en la direccion, y no poder leer
 * la orden no es lo mismo que no exista: se puede reintentar, se ve que esta trabajando y se dice donde ver como quedo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TOPE_ACCION_MS } from "../auth/con-tope";
import { buscarElementos, cargarReal, espia } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

type Pagina = typeof import("../../app/(marketplace)/pagar/[orden]/page");
type PantallaDeError = typeof import("../../app/(marketplace)/pagar/[orden]/error");

const ORDEN = "00000000-0000-4000-8000-000000000001";
const COMPRADOR = "00000000-0000-4000-8000-00000000000b";
const enlace = { default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) };

interface Lectura {
  data: { id: string; buyer_id: string; chat_id: string; estado: string; monto_autorizado: number } | null;
  error: { code: string; message: string } | null;
}

/** Abre la pagina real con lo que contesta la base; a donde manda se lee en el error que lanza Next. */
async function abrir(lectura: Lectura, busqueda: Record<string, string> = {}) {
  const consulta = { select: () => consulta, eq: () => consulta, maybeSingle: async () => lectura };
  const { default: PagarPage } = await cargarReal<Pagina>("app/(marketplace)/pagar/[orden]/page.tsx", {
    stubs: {
      "next/navigation": {
        notFound: () => { throw new Error("NO_EXISTE"); },
        redirect: (ruta: string) => { throw new Error(`VA_A ${ruta}`); },
      },
      "@/lib/supabase/server": {
        createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: COMPRADOR } } }) }, from: () => consulta }),
      },
      "@/lib/pagos/flag": { pagosHabilitado: () => true },
    },
    aislarEntrada: { reales: ["@/lib/pagos/acciones", "@/lib/pagos/pantalla-pago"] },
  });
  return PagarPage({ params: Promise.resolve({ orden: ORDEN }), searchParams: Promise.resolve(busqueda) });
}

const orden = (estado: string): Lectura => ({
  data: { id: ORDEN, buyer_id: COMPRADOR, chat_id: "c1", estado, monto_autorizado: 10_000 },
  error: null,
});

test("si la base falla al leer la orden no dice «no encontrada»: lo deja a la pantalla de reintentar", async () => {
  await assert.rejects(abrir({ data: null, error: { code: "57014", message: "canceling statement" } }), (error: Error) => {
    assert.doesNotMatch(error.message, /NO_EXISTE|VA_A|canceling/);
    return true;
  });
  await assert.rejects(abrir({ data: null, error: null }), /NO_EXISTE/, "la que no existe, o es de otra persona, si");
});

test("si Stripe dejo el secreto del pago en la direccion, se vuelve a entrar sin el antes de pintar nada", async () => {
  const vuelta = { payment_intent: "pi_1", payment_intent_client_secret: "sintetico", redirect_status: "succeeded" };
  await assert.rejects(abrir(orden("pendiente_pago"), vuelta), new RegExp(`VA_A /pagar/${ORDEN}$`));
});

test("la orden por pagar se abre; la que ya avanzo manda al chat", async () => {
  assert.ok(await abrir(orden("pendiente_pago")));
  await assert.rejects(abrir(orden("autorizada")), /VA_A \/chat\/c1/);
});

// Que «Reintentar» vuelve a pedir la pagina se comprueba en app/limites-de-error.test.tsx, con el limite real de Next.
test("la pantalla de reintentar ofrece los mensajes y no dice como quedo el pago, porque no se sabe", async () => {
  const { default: PagarError } = await cargarReal<PantallaDeError>("app/(marketplace)/pagar/[orden]/error.tsx", { stubs: { "next/link": enlace } });
  const html = renderToStaticMarkup(createElement(PagarError as unknown as () => ReactNode));
  assert.match(html, /No pudimos cargar tu pago/);
  assert.match(html, /<a href="\/chat">/);
  assert.doesNotMatch(html, /cobró|apartado|cancel/i);
});

/**
 * La pantalla de reintentar, con los hooks a la vista. `montar` la pone como lo hace Next: de nuevo cada vez que la
 * pagina falla, con el `retry` del limite de error donde cayo.
 */
async function pantallaDeReintentar() {
  let pintor = pintorDeCliente();
  let efecto: () => (() => void) | void = () => {};
  const hook = (nombre: string) => (...args: unknown[]) => (pintor.react[nombre] as (...a: unknown[]) => unknown)(...args);
  const { default: PagarError } = await cargarReal<PantallaDeError>("app/(marketplace)/pagar/[orden]/error.tsx", {
    stubs: {
      react: { useState: hook("useState"), useRef: hook("useRef"), useEffect: (nuevo: typeof efecto) => { efecto = nuevo; } },
      "next/link": enlace,
    },
  });
  const montar = (retry: () => void) => {
    pintor = pintorDeCliente();
    const pantalla = pintor.montar(PagarError, { error: new Error("prueba"), reset: () => {}, retry });
    return {
      tocar: pantalla.tocar,
      boton: () => {
        const { props } = buscarElementos(pantalla.arbol(), "button")[0]!;
        return [textoDe({ props }), props?.["aria-disabled"] === true ? "ocupado" : "listo"];
      },
      props: () => buscarElementos(pantalla.arbol(), "button")[0]!.props,
      dice: () => textoDe(buscarElementos(pantalla.arbol(), "p")[0]),
      /** Pinta y corre el efecto que dejo la pintada; devuelve su limpieza. */
      efecto: () => { pantalla.arbol(); return efecto(); },
    };
  };
  return montar;
}

const LA_PRIMERA = "Intenta de nuevo. También puedes ver cómo va en el chat de la venta.";
const OTRA_VEZ = "Sigue sin cargar. Espera un momento e intenta de nuevo, o mira cómo va en el chat de la venta.";

test("«Reintentar» enseña que está trabajando y no se puede tocar dos veces", async () => {
  const retry = espia();
  const pantalla = (await pantallaDeReintentar())(retry);
  assert.deepEqual([...pantalla.boton(), pantalla.dice()], ["Reintentar", "listo", LA_PRIMERA]);
  await pantalla.tocar("Reintentar");
  assert.equal(retry.llamadas.length, 1);
  assert.deepEqual([...pantalla.boton(), pantalla.dice()], ["Reintentando…", "ocupado", LA_PRIMERA]);
  await pantalla.tocar("Reintentando…");
  assert.equal(retry.llamadas.length, 1, "ya hay un reintento en marcha");
});

test("«Reintentando…» se lee igual de bien que el botón y no pierde el foco", async () => {
  const pantalla = (await pantallaDeReintentar())(() => {});
  const antes = pantalla.props()?.className;
  await pantalla.tocar("Reintentar");
  const { className, disabled } = pantalla.props() ?? {};
  assert.equal(disabled, undefined, "desactivado soltaría el foco");
  assert.equal(className, antes);
  assert.doesNotMatch(String(className), /opacity/);
});

test("si nadie contesta, a los 20 segundos se puede volver a tocar y dice que sigue sin cargar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pantalla = (await pantallaDeReintentar())(() => {});
  pantalla.efecto();
  t.mock.timers.tick(TOPE_ACCION_MS);
  assert.equal(pantalla.dice(), LA_PRIMERA, "sin reintentar no corre ningún plazo");

  await pantalla.tocar("Reintentar");
  pantalla.efecto();
  t.mock.timers.tick(TOPE_ACCION_MS - 1);
  assert.deepEqual(pantalla.boton(), ["Reintentando…", "ocupado"]);
  t.mock.timers.tick(1);
  assert.deepEqual([...pantalla.boton(), pantalla.dice()], ["Reintentar", "listo", OTRA_VEZ]);

  await pantalla.tocar("Reintentar");
  const quitar = pantalla.efecto();
  quitar?.();
  t.mock.timers.tick(TOPE_ACCION_MS);
  assert.deepEqual(pantalla.boton(), ["Reintentando…", "ocupado"], "al quitarse la pantalla su plazo se va con ella");
});
