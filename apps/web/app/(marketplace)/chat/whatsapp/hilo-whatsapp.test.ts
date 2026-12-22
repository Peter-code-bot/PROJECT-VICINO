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
  assert.deepEqual(leer.llamadas, [[CONV, ANTES], [CONV, null]]);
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

/**
 * El hilo con memoria: lo que se guarda al pintar o al enviar se ve en la vuelta
 * siguiente. Como React, si algo cambia mientras se pinta, vuelve a pintar.
 */
async function hiloConMemoria(...respuestas: Array<() => Promise<object>>) {
  const memoria: unknown[] = [];
  let turno = 0;
  let cambio = false;
  const { HiloWhatsApp } = await cargarHilo(
    {
      useState: (inicial: unknown) => {
        const n = turno++;
        if (!(n in memoria)) memoria[n] = typeof inicial === "function" ? inicial() : inicial;
        const guardar = (valor: unknown) => {
          memoria[n] = valor;
          cambio = true;
        };
        return [memoria[n], guardar];
      },
      useTransition: () => [false, (fn: () => unknown) => fn()],
    },
    { "./actions": { ...NUNCA, responderWhatsApp: () => respuestas.shift()?.() } },
  );
  const pintar = (mensajes = props().mensajes) => {
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      turno = 0;
      cambio = false;
      const arbol = HiloWhatsApp(props({ mensajes }));
      if (!cambio) return arbol;
    }
    throw new Error("el hilo no deja de pintarse");
  };
  const llamar = (arbol: unknown, tipo: string, evento: string, dato: object) =>
    (buscarElementos(arbol, tipo)[0]?.props?.[evento] as (e: object) => void)(dato);
  const escribir = (value: string) => llamar(pintar(), "textarea", "onChange", { target: { value } });
  return {
    escribir,
    responder: async (value: string, mensajes?: Props["mensajes"]) => {
      escribir(value);
      llamar(pintar(mensajes), "form", "onSubmit", { preventDefault: () => {} });
      await new Promise((listo) => setTimeout(listo, 5));
    },
    /** El aviso que sale bajo la caja y lo que queda escrito en ella. */
    ver: (mensajes?: Props["mensajes"]) => {
      const arbol = pintar(mensajes);
      return {
        aviso: buscarElementos(arbol, "span")[0]?.props?.children ?? null,
        texto: buscarElementos(arbol, "textarea")[0]?.props?.value,
      };
    },
  };
}

const RESPUESTA = "Va para allá.\nLlega en 20 minutos";
const seCorta = async () => {
  throw new TypeError("Failed to fetch");
};
/** El hilo de antes y, un minuto despues, la respuesta. */
const conRespuesta = (cambios: Partial<Props["mensajes"][number]> = {}): Props["mensajes"] => [
  ...props().mensajes,
  { id: "m3", direccion: "saliente", tipo: "text", texto: RESPUESTA, estado: "enviado", error_codigo: null, marca_tiempo: "2026-12-01T10:01:00.5+00:00", ...cambios },
];

test("si la llamada se corta al enviar, el texto se queda y se dice que no se sabe si salio", async () => {
  const hilo = await hiloConMemoria(seCorta, async () => ({ ok: true }));
  await hilo.responder(` ${RESPUESTA} `);
  assert.deepEqual(hilo.ver(), { aviso: MENSAJE_SIN_CONFIRMAR, texto: ` ${RESPUESTA} ` });
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(), { aviso: null, texto: "" }, "el envio siguiente quita el aviso anterior");
});

test("tras una llamada cortada, si la respuesta aparece enviada en el hilo se quitan el aviso y el texto", async () => {
  for (const estado of ["enviado", "entregado", "leido"]) {
    const hilo = await hiloConMemoria(seCorta);
    await hilo.responder(` ${RESPUESTA} `);
    assert.deepEqual(hilo.ver(conRespuesta({ estado })), { aviso: null, texto: "" }, estado);
  }
});

test("tras una llamada cortada, si la respuesta aparece fallida el texto se queda para mandarlo otra vez", async () => {
  const hilo = await hiloConMemoria(seCorta);
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(conRespuesta({ estado: "fallido", error_codigo: 131047 })), { aviso: null, texto: RESPUESTA });
});

test("tras una llamada cortada, solo cuenta la respuesta que se estaba mandando", async () => {
  const casos: Record<string, Parameters<typeof conRespuesta>[0]> = {
    "sigue sin confirmar": { estado: "pendiente" },
    "una igual que ya estaba": { marca_tiempo: ANTES },
    "otra respuesta": { texto: "Otra cosa" },
    "el cliente escribio lo mismo": { direccion: "entrante", estado: "recibido" },
  };
  for (const [caso, cambios] of Object.entries(casos)) {
    const hilo = await hiloConMemoria(seCorta);
    await hilo.responder(RESPUESTA);
    assert.deepEqual(hilo.ver(conRespuesta(cambios)), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA }, caso);
  }
});

test("si al enviar no habian cargado los mensajes, una respuesta vieja igual no quita el aviso", async () => {
  const hilo = await hiloConMemoria(seCorta);
  await hilo.responder(RESPUESTA, []);
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA });
});

test("lo que se escribe despues del corte no se borra", async () => {
  const hilo = await hiloConMemoria(seCorta);
  await hilo.responder(RESPUESTA);
  hilo.escribir("Otra respuesta");
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: null, texto: "Otra respuesta" });
});

test("la respuesta que se corto no quita el error de un envio posterior", async () => {
  const hilo = await hiloConMemoria(seCorta, async () => ({ ok: false, error: "Espera un momento." }));
  await hilo.responder(RESPUESTA);
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: "Espera un momento.", texto: RESPUESTA });
});
