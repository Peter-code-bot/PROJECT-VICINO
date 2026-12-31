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
  sePuedeBorrar: true,
  ...cambios,
});

async function pintar(cambios?: Partial<Props>) {
  const { HiloWhatsApp } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/hilo-whatsapp.tsx", {
    stubs: {
      "./actions": NUNCA,
      "../borrar-actions": {},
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

test("si no se pudo comprobar el numero lo dice y trae con que volver a mirar; los demas estados no", async () => {
  const actualizar = /<button[^>]*>.*Actualizar<\/button>/;
  const html = await pintar({ estadoCanal: "desconocido" });
  assert.match(html, /No se pudo comprobar el estado de tu número\. Recarga la página/);
  assert.match(html, actualizar);
  for (const estadoCanal of ["activo", "pausado", "desconectado"] as const) assert.doesNotMatch(await pintar({ estadoCanal }), actualizar);
  // Ahi ese aviso no sale.
  assert.doesNotMatch(await pintar({ estadoCanal: "desconocido", viendoAnteriores: true }), actualizar);
});

test("si no cargan los mensajes trae con que pedirlos otra vez", async () => {
  const refrescos = espia<[]>();
  const { HiloWhatsApp } = await cargarHilo({}, { "next/navigation": { useRouter: () => ({ refresh: refrescos }) } });
  const reintentar = (cambios?: Partial<Props>) => buscarElementos(HiloWhatsApp(props(cambios)), "button").find((b) => b.props?.children === "Reintentar");
  assert.equal(reintentar(), undefined);
  (reintentar({ errorCarga: true, mensajes: [] })?.props?.onClick as () => void)();
  assert.equal(refrescos.llamadas.length, 1);
});

test("sin nada escrito por el cliente dice cuando se puede contestar: ni que la ventana cerro, ni que nunca escribio, porque la conversacion se pudo borrar", async () => {
  const sinEscribir = /Cuando este cliente te escriba, podrás contestarle desde aquí\./;
  const html = await pintar({ ultimoEntranteAt: null });
  assert.match(html, sinEscribir);
  assert.doesNotMatch(html, /cerró|vuelva|todavía no/);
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
    assert.match(burbuja, /<p [^>]*class="[^"]*italic[^"]*">Se eliminó este mensaje<.*<time/);
    assert.doesNotMatch(burbuja, /Editado|aria-label|no compatible/);
  }

  const fallo = { estado: "fallido", tipo: "unknown", texto: null };
  assert.match((await pinta(fallo))[1]!, /No se envió/);
  assert.doesNotMatch((await pinta({ ...fallo, eliminado_at: ANTES }))[1]!, /No se envió/);
});

test("se puede borrar cada mensaje menos el que quiza se esta mandando, y de lo borrado ya no se ofrece", async () => {
  const BorrarMensaje = () => null;
  const [entrante, saliente] = props().mensajes;
  assert.ok(entrante && saliente);
  const hace = (segundos: number) => new Date(Date.now() - segundos * 1000).toISOString();
  const mensajes = [
    { ...entrante, id: "suyo" },
    { ...saliente, id: "enviado", estado: "enviado", marca_tiempo: hace(5) },
    { ...saliente, id: "fallido", estado: "fallido", marca_tiempo: hace(5) },
    { ...saliente, id: "en-camino", marca_tiempo: hace(110) },
    { ...saliente, id: "sin-confirmar", marca_tiempo: hace(130) },
    { ...entrante, id: "audio", tipo: "audio", texto: null },
    { ...entrante, id: "borrado", tipo: "unknown", texto: null, eliminado_at: ANTES },
  ];
  const seBorran = async (react: object = {}) => {
    const { HiloWhatsApp } = await cargarHilo(react, { "./borrar-en-el-hilo": { BorrarMensaje, OpcionesDeConversacion: () => null } });
    return buscarElementos(HiloWhatsApp(props({ mensajes })), BorrarMensaje).map((boton) => boton.props);
  };
  const botones = await seBorran();
  assert.deepEqual(botones.map((b) => b?.mensajeId), ["suyo", "enviado", "fallido", "sin-confirmar", "audio"]);
  assert.deepEqual(botones[0], { red: "whatsapp", conversacionId: CONV, mensajeId: "suyo", texto: "Hola", estado: "recibido", descritoPor: "mensaje-suyo" });
  assert.deepEqual(botones.map((b) => b?.estado), ["recibido", "enviado", "fallido", "pendiente", "recibido"], "de eso depende lo que dice la pregunta");
  assert.equal(botones.at(-1)?.texto, "[Audio]", "la pregunta no sale en blanco");
  // En el servidor no se sabe que hora es en el telefono.
  assert.deepEqual((await seBorran({ useSyncExternalStore: () => false })).map((b) => b?.mensajeId), ["suyo", "enviado", "fallido", "audio"]);
});

test("la conversacion se borra hasta el ultimo mensaje a la vista; sin el, o viendo los anteriores, no se ofrece", async () => {
  const OpcionesDeConversacion = () => null;
  const { HiloWhatsApp } = await cargarHilo({}, { "./borrar-en-el-hilo": { BorrarMensaje: () => null, OpcionesDeConversacion } });
  const menu = (cambios?: Partial<Props>) => buscarElementos(HiloWhatsApp(props(cambios)), OpcionesDeConversacion).map((uno) => uno.props);
  const [primero, ultimo] = props().mensajes;
  assert.ok(primero && ultimo);
  const mensajes = [primero, { ...ultimo, marca_tiempo: "2026-12-01T10:05:00.654321+00:00" }];
  assert.deepEqual(menu({ mensajes }), [{ red: "whatsapp", conversacionId: CONV, hasta: "2026-12-01T10:05:00.654321+00:00" }]);
  assert.deepEqual([menu({ mensajes, viendoAnteriores: true }), menu({ mensajes: [], errorCarga: true })], [[], []]);
});

test("con la base de antes no hay ningun boton para borrar, ni el enlace que los salta; lo demas sigue igual", async () => {
  const html = await pintar({ sePuedeBorrar: false });
  assert.doesNotMatch(html, /Borrar mensaje|Opciones de la conversación|Ir a la respuesta/);
  assert.match(html, /Hola.*Buenas.*<textarea id="respuesta-whatsapp"/);
});

test("el boton de cada mensaje se oye con lo que dice, y el menu de la conversacion va arriba", async () => {
  const html = await pintar({ mensajes: props().mensajes.map((m) => ({ ...m, estado: "leido" })) });
  const [cabecera, ...burbujas] = [html.slice(0, html.indexOf("<ol")), ...[...html.matchAll(/<li.*?<\/li>/g)].map(([li]) => li)];
  assert.match(cabecera, /<button[^>]*aria-label="Opciones de la conversación"[^>]*aria-haspopup="menu"/);
  assert.equal(burbujas.length, 2);
  for (const [n, dice] of [[0, "Hola"], [1, "Buenas"]] as const) {
    const boton = /<button[^>]*aria-label="Borrar mensaje"[^>]*aria-describedby="([^"]*)"/.exec(burbujas[n]!);
    assert.ok(boton);
    assert.match(burbujas[n]!, new RegExp(`<p id="${boton[1]}"[^>]*>${dice}</p>`));
    assert.match(burbujas[n]!, /^<li tabindex="-1"/, "ahi va el foco cuando el boton se va");
    assert.equal(/^<li[^>]*class="[^"]*\bflex-row-reverse\b/.test(burbujas[n]!), dice === "Buenas", "el boton queda del lado de adentro");
  }
  assert.match(html, /^<div[^>]*><div class="sticky top-0 [^"]*"/, "el hilo se abre hasta abajo: el nombre y el menu no se van");
});

test("con teclado se llega a la caja sin pasar por el boton de cada mensaje", async () => {
  const html = await pintar();
  const [enlace, caja] = [html.search(/<a href="#respuesta-whatsapp"[^>]*>Ir a la respuesta<\/a>/), html.indexOf('<textarea id="respuesta-whatsapp"')];
  assert.ok(enlace > 0 && enlace < html.indexOf("<ol") && caja > enlace);
  assert.doesNotMatch(await pintar({ viendoAnteriores: true }), /Ir a la respuesta/, "ahi no hay caja");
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

interface Cambio {
  eventType: string;
  old: { id?: string };
}

/** El hilo escuchando en vivo: `estado` es lo que dice el canal, y `llega` un aviso de esa tabla. */
async function enVivo() {
  const refrescar = espia<[]>();
  const alSalir: (() => void)[] = [];
  const oyentes: Array<{ tabla: string; evento: string; avisar: (cambio: Cambio) => void }> = [];
  let estado: (paso: string) => void = () => {};
  const canal: object = {
    on: (_: string, { table, event }: { table: string; event: string }, avisar: (cambio: Cambio) => void) => {
      oyentes.push({ tabla: table, evento: event, avisar });
      return canal;
    },
    subscribe: (alCambiar: typeof estado = () => {}) => { estado = alCambiar; },
  };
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
  /** Cuantas veces se habia vuelto a pedir la conversacion despues de cada paso. */
  const trasCada = async (...pasos: Array<() => void>) => {
    const pedidas: number[] = [];
    for (const paso of pasos) {
      paso();
      await new Promise((listo) => setTimeout(listo, 350));
      pedidas.push(refrescar.llamadas.length);
    }
    alSalir.forEach((salir) => salir());
    return pedidas;
  };
  return {
    trasCada,
    estado: (paso: string) => estado(paso),
    llega: (tabla: string, cambio: Cambio) =>
      oyentes.filter((o) => o.tabla === tabla && (o.evento === "*" || o.evento === cambio.eventType)).forEach((o) => o.avisar(cambio)),
  };
}

test("al conectarse, y al volver de segundo plano, se pide la conversacion otra vez: lo que llego mientras tanto no se pierde", async () => {
  const hilo = await enVivo();
  assert.deepEqual(await hilo.trasCada(() => hilo.estado("CHANNEL_ERROR"), () => hilo.estado("SUBSCRIBED")), [0, 1]);
});

test("si en otro aparato se quita la red, la conversacion abierta no se queda en pantalla", async () => {
  const hilo = await enVivo();
  const cambio = (eventType: string, id: string) => () => hilo.llega("conversaciones_whatsapp", { eventType, old: { id } });
  // Supabase no filtra los DELETE: puede llegar el de otra conversacion.
  assert.deepEqual(await hilo.trasCada(cambio("DELETE", "otra"), cambio("DELETE", CONV), cambio("UPDATE", CONV)), [0, 1, 2]);
});
