/** El hilo de WhatsApp puesto en Instagram y Messenger: aqui se prueba lo que cambia. */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../../lib/pruebas/cargar-real";

type Modulo = typeof import("./hilo-redes");
type Props = Parameters<Modulo["HiloRedes"]>[0];

const CONV = "11111111-1111-4111-8111-111111111111";
const ANTES = "2026-12-01T10:00:00.123456+00:00";
const mensaje = (cambios: Partial<Props["mensajes"][number]>) => ({
  id: "m1", direccion: "entrante" as const, tipo: "text", texto: "Hola", estado: "recibido", error_codigo: null, marca_tiempo: ANTES, ...cambios,
});
const props = (red: Props["red"], cambios: Partial<Props> = {}): Props => ({
  red,
  conversacionId: CONV,
  nombre: "Clara",
  numero: "Instagram · @clara",
  ultimoEntranteAt: new Date().toISOString(),
  estadoCanal: "activo",
  mensajes: [mensaje({})],
  errorCarga: false,
  anterioresDesde: null,
  viendoAnteriores: false,
  porLeer: null,
  sePuedeBorrar: true,
  ...cambios,
});

/** Los de WhatsApp fallan: si el hilo los llama, contesta por la red equivocada. */
const equivocada = async () => {
  throw new Error("esta conversacion no es de WhatsApp");
};
const acciones = () => {
  const responderRedes = espia<[unknown]>();
  const marcarLeidaRedes = espia<[unknown]>();
  return {
    responderRedes: Object.assign(async (datos: unknown) => (responderRedes(datos), { ok: true, mensajeId: "m9" }), { llamadas: responderRedes.llamadas }),
    marcarLeidaRedes: Object.assign(async (datos: unknown) => (marcarLeidaRedes(datos), { ok: true }), { llamadas: marcarLeidaRedes.llamadas }),
    responderWhatsApp: equivocada,
    marcarLeidaWhatsApp: equivocada,
  };
};

async function pintar(red: Props["red"], cambios?: Partial<Props>) {
  const nunca = acciones();
  const { HiloRedes } = await cargarReal<Modulo>("app/(marketplace)/chat/redes/hilo-redes.tsx", {
    stubs: {
      "./actions": nunca,
      "../borrar-actions": {},
      "@/app/(marketplace)/chat/whatsapp/actions": nunca,
      "next/navigation": { useRouter: () => ({ refresh: () => {} }) },
      "@/lib/supabase/client": {},
    },
  });
  return renderToStaticMarkup(createElement(HiloRedes, props(red, cambios)));
}

test("dice de que red es y manda a sus propias paginas", async () => {
  for (const [red, nombre] of [["instagram", "Instagram"], ["messenger", "Messenger"]] as const) {
    const html = await pintar(red, { anterioresDesde: ANTES });
    assert.match(html, new RegExp(`Puedes responder durante .* \\(ventana de 24 horas de ${nombre}\\)`));
    assert.ok(html.includes(`href="/chat/redes/${CONV}?antes=${encodeURIComponent(ANTES)}"`));
    assert.doesNotMatch(html, /WhatsApp/);
  }
});

test("los mensajes sin texto, los que fallaron y la pausa se explican con las palabras de la red", async () => {
  const html = await pintar("instagram", {
    estadoCanal: "pausado",
    mensajes: [
      mensaje({ id: "a", tipo: "story_reply", texto: "¡Qué rico!" }),
      mensaje({ id: "b", direccion: "saliente", texto: "Gracias", estado: "fallido", error_codigo: 2534022 }),
    ],
  });
  assert.match(html, /\[Respuesta a una historia\] ¡Qué rico!/);
  assert.match(html, /No se envió: .*Instagram ya no permite responder/);
  assert.match(html, /Tu Instagram está en pausa/);
  assert.match(await pintar("messenger", { estadoCanal: "pausado" }), /Tu página de Facebook está en pausa/);
  const sinSaber = await pintar("messenger", { estadoCanal: "desconocido" });
  assert.match(sinSaber, /No se pudo comprobar/);
  assert.doesNotMatch(sinSaber, /recarga/i, "dentro de la app no se puede recargar");
});

test("la que su tienda soltó se lee y no se contesta: lo dice y lleva a «Mis redes»", async () => {
  for (const [red, nombre] of [["instagram", "Instagram"], ["messenger", "Messenger"]] as const) {
    const html = await pintar(red, { estadoCanal: "desconectado" });
    assert.match(html, new RegExp(`Tu ${nombre} ya no está conectado a VICINO\\. Puedes leer esta conversación, pero no contestarla aquí\\.`));
    assert.match(html, /<a [^>]*href="\/vender\/redes"[^>]*>Ir a Mis redes<\/a>/);
    assert.match(html, /<textarea[^>]* disabled=""/);
    assert.match(html, /Hola/, "lo que ya estaba escrito se sigue leyendo");
    assert.doesNotMatch(html, /Puedes responder|volver a conectar|en pausa/);
  }
  for (const estadoCanal of ["activo", "pausado", "desconocido"] as const) assert.doesNotMatch(await pintar("instagram", { estadoCanal }), /vender\/redes/);
  assert.doesNotMatch(await pintar("instagram", { estadoCanal: "desconectado", viendoAnteriores: true }), /vender\/redes/, "ahí no hay caja que explicar");
});

test("lo borrado deja su hueco y nada mas: ni «Editado», ni un aviso de su envio, ni un boton para borrarlo otra vez", async () => {
  for (const red of ["instagram", "messenger"] as const) {
    const BorrarMensaje = () => null;
    const f = await abrir(red, "", {}, { "./borrar-en-el-hilo": { BorrarMensaje, OpcionesDeConversacion: () => null } });
    const arbol = f.arbol({
      mensajes: [
        mensaje({ id: "entero" }),
        mensaje({ id: "suyo", tipo: "deleted", texto: null, editado_at: ANTES }),
        ...["enviado", "pendiente", "fallido"].map((estado) => mensaje({ id: estado, direccion: "saliente", tipo: "deleted", texto: null, estado })),
      ],
    });
    assert.deepEqual(buscarElementos(arbol, BorrarMensaje).map((b) => b.props), [
      { red, conversacionId: CONV, mensajeId: "entero", texto: "Hola", estado: "recibido", descritoPor: "mensaje-entero" },
    ]);
    const [, ...huecos] = buscarElementos(arbol, "li");
    assert.equal(huecos.length, 4);
    for (const hueco of huecos) {
      const [dice, hora, ...mas] = buscarElementos(hueco, "p");
      assert.deepEqual([dice?.props?.children, dice?.props?.className, mas], ["[Mensaje eliminado]", "italic", []]);
      assert.deepEqual((hora?.props?.children as unknown[]).filter(Boolean).length, 1, "solo la hora");
    }
  }
});

/** El hilo con los hooks de React de mentira y lo que haya escrito en la caja. */
async function abrir(red: Props["red"], escrito = "", react: object = {}, stubs: Record<string, object> = {}) {
  const suyas = acciones();
  let primero = true;
  const { HiloRedes } = await cargarReal<Modulo>("app/(marketplace)/chat/redes/hilo-redes.tsx", {
    stubs: {
      react: {
        useEffect: () => {},
        useRef: (current: unknown) => ({ current }),
        // El primer estado del hilo es el texto de la caja.
        useState: (v: unknown) => {
          const valor = primero ? escrito : typeof v === "function" ? v() : v;
          primero = false;
          return [valor, () => {}];
        },
        useSyncExternalStore: () => true,
        useTransition: () => [false, (f: () => unknown) => f()],
        // El boton de enviar lo usa al cargarse.
        forwardRef: (pintar: unknown) => pintar,
        ...react,
      },
      "./actions": suyas,
      "./borrar-en-el-hilo": { BorrarMensaje: () => null, OpcionesDeConversacion: () => null },
      "@/app/(marketplace)/chat/whatsapp/actions": suyas,
      "next/navigation": { useRouter: () => ({ refresh: () => {} }) },
      "@/lib/supabase/client": {},
      ...stubs,
    },
  });
  const arbol = (cambios?: Partial<Props>) => {
    primero = true;
    const elemento = HiloRedes(props(red, cambios));
    return (elemento.type as (p: object) => unknown)(elemento.props as object);
  };
  return { arbol, suyas };
}
const responder = (arbol: unknown) => (buscarElementos(arbol, "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: () => {} });
const textos = (arbol: unknown) => JSON.stringify(buscarElementos(arbol, "p").map((p) => p.props?.children));
const seEnvia = (arbol: unknown) => buscarPorProp(arbol, "type", "submit")[0]?.disabled === false;

test("contesta por su red", async () => {
  const f = await abrir("instagram", " Hola ");
  responder(f.arbol());
  assert.deepEqual(f.suyas.responderRedes.llamadas, [[{ conversacionId: CONV, texto: "Hola" }]]);
});

test("lo que no cabe se dice antes de mandarlo: Instagram cuenta bytes y Messenger caracteres", async () => {
  const largo = "ñ".repeat(501);
  const instagram = await abrir("instagram", largo);
  const arbol = instagram.arbol();
  responder(arbol);
  assert.deepEqual(instagram.suyas.responderRedes.llamadas, [], "no se manda algo que Meta va a rechazar");
  assert.match(textos(arbol), /demasiado largo\. Divídelo en dos\. ","1002\/1000/);
  assert.equal(seEnvia(arbol), false);
  const messenger = await abrir("messenger", largo);
  responder(messenger.arbol());
  assert.equal(messenger.suyas.responderRedes.llamadas.length, 1);
  assert.equal(seEnvia(messenger.arbol()), true);
  assert.match(textos(messenger.arbol()), /\[null,"501\/2000"\]/);
});

test("se mide lo que se manda: el salto de linea que se pega al final no cuenta", async () => {
  const justo = await abrir("instagram", `${"a".repeat(1000)}\n`);
  const arbol = justo.arbol();
  responder(arbol);
  assert.deepEqual(justo.suyas.responderRedes.llamadas, [[{ conversacionId: CONV, texto: "a".repeat(1000) }]]);
  assert.equal(seEnvia(arbol), true);
  assert.match(textos(arbol), /\[null,"1000\/1000"\]/);
});

test("la caja no recorta lo que se pega: se mandaria la mitad sin que nadie lo note", async () => {
  const caja = buscarElementos((await abrir("instagram")).arbol(), "textarea")[0]?.props;
  assert.ok(caja);
  assert.equal(caja.maxLength, undefined);
});

test("escucha en vivo sus tablas y marca leida en su red", async () => {
  const escuchadas: string[] = [];
  const canal: object = { on: (_: string, { table }: { table: string }) => (escuchadas.push(table), canal), subscribe: () => canal };
  const limpiar: Array<() => void> = [];
  const f = await abrir(
    "messenger",
    "",
    { useEffect: (efecto: () => (() => void) | undefined) => void limpiar.push(efecto() ?? (() => {})) },
    {
      "@/lib/supabase/client": { createClient: () => ({ channel: () => canal }) },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({ registrar: (_: string, crear: (a: object) => void) => (crear({ vigente: () => true }), () => {}) }),
      },
      "@/lib/whatsapp/borrador": { leerBorrador: () => null, guardarBorrador: () => {} },
    },
  );
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.assign(globalThis, { document: documento, window: new EventTarget() });
  try {
    f.arbol({ porLeer: ANTES });
    await new Promise((listo) => setTimeout(listo, 5));
  } finally {
    limpiar.forEach((l) => l());
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  }
  assert.deepEqual(escuchadas, ["mensajes_meta", "conversaciones_meta"]);
  assert.deepEqual(f.suyas.marcarLeidaRedes.llamadas, [[{ conversacionId: CONV }]]);
});
