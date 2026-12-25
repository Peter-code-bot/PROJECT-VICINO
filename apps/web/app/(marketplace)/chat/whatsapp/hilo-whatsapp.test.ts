import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, espia } from "../../../../lib/pruebas/cargar-real";
import { MENSAJE_SIN_CONFIRMAR } from "../../../../lib/whatsapp/presentacion";

type Modulo = typeof import("./hilo-whatsapp");
type Props = Parameters<Modulo["HiloWhatsApp"]>[0];

const CONV = "11111111-1111-4111-8111-111111111111";
const ANTES = "2026-12-01T10:00:00.123456+00:00";
const NUNCA = { marcarLeidaWhatsApp: async () => ({ ok: true }), responderWhatsApp: async () => ({ ok: true }) };

const props = (cambios: Partial<Props> = {}): Props => ({
  conversacionId: CONV,
  nombre: "Clara",
  numero: "+5215512345678",
  ultimoEntranteAt: new Date().toISOString(),
  estadoCanal: "activo",
  mensajes: [
    { id: "m1", direccion: "entrante", tipo: "text", texto: "Hola", estado: "recibido", error_codigo: null, marca_tiempo: ANTES },
    { id: "m2", direccion: "saliente", tipo: "text", texto: "Buenas", estado: "pendiente", error_codigo: null, marca_tiempo: ANTES },
  ],
  errorCarga: false,
  anterioresDesde: null,
  viendoAnteriores: false,
  porLeer: null,
  ...cambios,
});

async function pintar(cambios?: Partial<Props>) {
  const { HiloWhatsApp } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/hilo-whatsapp.tsx", {
    stubs: {
      "./actions": NUNCA,
      "@/app/(marketplace)/chat/whatsapp/actions": NUNCA,
      "next/navigation": { useRouter: () => ({ refresh: () => {} }) },
      "@/lib/supabase/client": {},
    },
  });
  return renderToStaticMarkup(createElement(HiloWhatsApp, props(cambios)));
}

test("los mensajes anteriores se abren con un enlace que lleva la hora completa", async () => {
  assert.doesNotMatch(await pintar(), /Ver mensajes anteriores/);
  const html = await pintar({ anterioresDesde: ANTES });
  assert.match(html, /<a[^>]*>Ver mensajes anteriores<\/a>/);
  assert.ok(html.includes(`href="/chat/whatsapp/${CONV}?antes=${encodeURIComponent(ANTES)}"`), "el + de la zona horaria va codificado");
  assert.match(html, /<form/);
});

test("viendo mensajes anteriores no se responde: hay un enlace para volver a los recientes", async () => {
  const html = await pintar({ viendoAnteriores: true });
  assert.doesNotMatch(html, /<form|Puedes responder/);
  assert.ok(html.includes(`href="/chat/whatsapp/${CONV}"`));
  assert.match(html, /Ver los más recientes/);
});

test("el de un numero que su tienda solto se lee y no se contesta: lo dice y lleva a «Mis redes»", async () => {
  const html = await pintar({ estadoCanal: "desconectado" });
  assert.match(html, /Tu WhatsApp ya no está conectado a VICINO\. Puedes leer esta conversación, pero no contestarla aquí\./);
  assert.match(html, /<a [^>]*href="\/vender\/redes"[^>]*>Ir a Mis redes<\/a>/);
  assert.match(html, /<textarea[^>]* disabled=""/);
  assert.match(html, /Hola/, "lo que ya estaba escrito se sigue leyendo");
  assert.doesNotMatch(html, /Puedes responder/);
});

test("si el cliente todavia no ha escrito lo dice, en lugar de una ventana que cerro", async () => {
  const sinEscribir = /Este cliente todavía no te ha escrito\. Cuando lo haga, podrás contestarle desde aquí\./;
  const html = await pintar({ ultimoEntranteAt: null });
  assert.match(html, sinEscribir);
  assert.doesNotMatch(html, /cerró|vuelva/);
  assert.match(html, /<textarea[^>]*disabled/);
  assert.match(await pintar({ ultimoEntranteAt: ANTES }), /cerró/);
  assert.doesNotMatch(await pintar({ ultimoEntranteAt: null, estadoCanal: "pausado" }), sinEscribir, "que el numero esta pausado va primero");
});

/** El componente con los hooks de React de mentira: cada prueba cambia solo lo que mira. */
const cargarHilo = (react: object = {}, stubs: Record<string, object> = {}) =>
  cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/hilo-whatsapp.tsx", {
    stubs: {
      react: {
        useEffect: () => {},
        useRef: (current: unknown) => ({ current }),
        useState: (v: unknown) => [typeof v === "function" ? v() : v, () => {}],
        useSyncExternalStore: () => true,
        useTransition: () => [false, () => {}],
        ...react,
      },
      "./actions": NUNCA,
      "next/navigation": { useRouter: () => ({}) },
      ...stubs,
    },
    aislarEntrada: { reales: ["@/lib/whatsapp/presentacion", "@/lib/whatsapp/ventana", "@/lib/utils"] },
  });

/** Lo que se lee en pantalla, con los hooks de mentira de cargarHilo. */
const textoDe = (Hilo: Modulo["HiloWhatsApp"], cambios?: Partial<Props>) =>
  buscarElementos(Hilo(props(cambios)), "p").map((p) => String(p?.props?.children)).join("\n");

test("un envio sin confirmar no promete una palomita ni pide esperar", async () => {
  const { HiloWhatsApp } = await cargarHilo();
  assert.ok(textoDe(HiloWhatsApp).includes(MENSAJE_SIN_CONFIRMAR));
  assert.doesNotMatch(MENSAJE_SIN_CONFIRMAR, /palomita|espera/i);
  assert.match(MENSAJE_SIN_CONFIRMAR, /dos veces/);
});

test("lo editado lo dice junto a su hora; lo eliminado deja su hueco, sin palomitas ni «Editado»", async () => {
  const [entrante, saliente] = props().mensajes.map((m) => ({ ...m, estado: "leido" }));
  assert.ok(entrante && saliente);
  const pinta = async (cambios: Partial<typeof entrante>) => {
    const html = await pintar({ mensajes: [{ ...entrante, ...cambios }, { ...saliente, ...cambios }] });
    return [...html.matchAll(/<li.*?<\/li>/g)].map(([li]) => li);
  };
  for (const burbuja of await pinta({})) assert.doesNotMatch(burbuja, /Editado|eliminó/);

  const editados = await pinta({ editado_at: ANTES, eliminado_at: null });
  assert.match(editados[0]!, />Hola<.*Editado.*<time/);
  assert.match(editados[1]!, />Buenas<.*Editado.*<time.*aria-label="Leído"/);

  const eliminados = await pinta({ tipo: "unknown", texto: null, editado_at: ANTES, eliminado_at: ANTES });
  assert.equal(eliminados.length, 2);
  for (const burbuja of eliminados) {
    assert.match(burbuja, /<p class="[^"]*italic[^"]*">Se eliminó este mensaje<.*<time/);
    assert.doesNotMatch(burbuja, /Editado|aria-label|no compatible/);
  }

  const fallo = { estado: "fallido", tipo: "unknown", texto: null };
  assert.match((await pinta(fallo))[1]!, /No se envió/);
  assert.doesNotMatch((await pinta({ ...fallo, eliminado_at: ANTES }))[1]!, /No se envió/);
});

test("mientras Meta contesta, un envio normal no dice que quiza no llego", async () => {
  const { HiloWhatsApp } = await cargarHilo();
  const hace = (segundos: number) => ({
    mensajes: props().mensajes.map((m) => ({ ...m, marca_tiempo: new Date(Date.now() - segundos * 1000).toISOString() })),
  });
  for (const segundos of [0, 16]) assert.ok(!textoDe(HiloWhatsApp, hace(segundos)).includes(MENSAJE_SIN_CONFIRMAR), `a los ${segundos} s`);
  assert.ok(textoDe(HiloWhatsApp, hace(60)).includes(MENSAJE_SIN_CONFIRMAR));
});

test("el hilo pide marcar leido lo que la pagina dice que falta por leer", async () => {
  const leer = espia<[string, string | null]>();
  const { HiloWhatsApp } = await cargarHilo({}, { "@/hooks/use-visible-whatsapp-read": { useVisibleWhatsAppRead: leer } });
  HiloWhatsApp(props({ porLeer: ANTES }));
  HiloWhatsApp(props({ porLeer: null }));
  assert.deepEqual(leer.llamadas.map(([conversacion, porLeer]) => [conversacion, porLeer]), [[CONV, ANTES], [CONV, null]]);
});

test("los mensajes anteriores dicen tambien el dia; en los recientes basta la hora", async () => {
  const { HiloWhatsApp } = await cargarHilo();
  const hora = (cambios?: Partial<Props>) => String(buscarElementos(HiloWhatsApp(props(cambios)), "time")[0]?.props?.children);
  assert.match(hora({ viendoAnteriores: true }), /\b1\b.*dic.*\d\d:\d\d/);
  assert.match(hora(), /^\d\d:\d\d/);
});

test("al conectarse, y al volver de segundo plano, se pide la conversacion otra vez: lo que llego mientras tanto no se pierde", async () => {
  const refrescar = espia<[]>();
  const alSalir: (() => void)[] = [];
  let estado: (paso: string) => void = () => {};
  const canal: object = { on: () => canal, subscribe: (alCambiar: typeof estado = () => {}) => { estado = alCambiar; } };
  const { HiloWhatsApp } = await cargarHilo(
    { useEffect: (efecto: () => (() => void) | undefined) => { alSalir.push(efecto() ?? (() => {})); } },
    {
      "next/navigation": { useRouter: () => ({ refresh: refrescar }) },
      "@/lib/supabase/client": { createClient: () => ({ channel: () => canal }) },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({
          registrar: (_nombre: string, crear: (alcance: object) => void) => {
            crear({ vigente: () => true });
            return () => {};
          },
        }),
      },
    },
  );
  HiloWhatsApp(props());
  const pedidas: number[] = [];
  for (const paso of ["CHANNEL_ERROR", "SUBSCRIBED"]) {
    estado(paso);
    await new Promise((listo) => setTimeout(listo, 350));
    pedidas.push(refrescar.llamadas.length);
  }
  alSalir.forEach((salir) => salir());
  assert.deepEqual(pedidas, [0, 1]);
});
