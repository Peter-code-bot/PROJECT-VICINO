/** Borrar no se deshace: se pregunta antes, y lo que se ve despues es lo que de verdad paso. */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { SessionCache } from "../../../../lib/session-cache";

type Modulo = typeof import("./borrar-en-el-hilo");
type Resultado = import("../borrar-actions").ResultadoBorrar;

interface Pregunta {
  titulo: string;
  descripcion: string;
  confirmar: string;
  pendiente: boolean;
  children?: unknown;
  onClose(): void;
  onConfirmar(): Promise<void>;
  restaurarFoco(): void;
}

const CONV = "11111111-1111-4111-8111-111111111111";
const MENSAJE = "22222222-2222-4222-8222-222222222222";
const SU_MENSAJE = { red: "instagram", conversacionId: CONV, mensajeId: MENSAJE, texto: "¿Tienen conchas?", estado: "recibido", descritoPor: "mensaje-1" } as const;
const NO_SE_SABE = "mal: No sabemos si se borró. Revisa tu internet e inténtalo de nuevo.";
const LISTA = "/api/session/chats?leidos=30";
const alMinuto = (minuto: number) => `2026-12-24T18:0${minuto}:00.123456+00:00`;

async function montar(cual: "mensaje" | "conversacion", borrar: () => Promise<Resultado> = async () => ({ ok: true }), estado = "recibido") {
  const pintor = pintorDeCliente();
  /** La memoria de sesion de verdad; lo que se le pide al servidor no llega. */
  const memoria = new SessionCache("yo", () => new Promise(() => {}));
  /** La hora de lo ultimo que se ve en el hilo. */
  let hasta = alMinuto(1);
  const pedidas: unknown[] = [];
  const sucesos: string[] = [];
  const vacio = () => null;
  const ConfirmacionCuenta = () => null;
  const DropdownMenuItem = () => null;
  const pedir = (que: string) => (input: unknown) => {
    pedidas.push([que, input]);
    return borrar();
  };
  const { BorrarMensaje, OpcionesDeConversacion } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/borrar-en-el-hilo.tsx", {
    stubs: {
      // El proveedor de sesion es el de verdad, con esa memoria.
      react: { ...pintor.react, createContext: () => ({}), useContext: () => memoria },
      "next/navigation": { useRouter: () => ({ replace: (a: string) => void sucesos.push(`va a ${a}`) }) },
      sonner: { toast: { success: (texto: string) => void sucesos.push(`bien: ${texto}`) } },
      "@/lib/avisar-error": { avisarError: (texto: string) => void sucesos.push(`mal: ${texto}`) },
      "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta },
      "@/components/ui/dropdown-menu": { DropdownMenu: vacio, DropdownMenuContent: vacio, DropdownMenuItem, DropdownMenuTrigger: vacio },
      "@/lib/session-events": { invalidateSessionData: (ruta: string) => void sucesos.push(`se vuelve a pedir ${ruta}`) },
      "@/lib/whatsapp/borrador": { guardarBorrador: (id: string, borrador: unknown) => void sucesos.push(`borrador ${id} ${JSON.stringify(borrador)}`) },
      "../borrar-actions": { borrarMensajeDeRed: pedir("mensaje"), borrarConversacionDeRed: pedir("conversacion") },
    },
  });
  const pantalla = cual === "mensaje"
    ? pintor.montar(BorrarMensaje, { ...SU_MENSAJE, estado })
    : pintor.montar(() => OpcionesDeConversacion({ red: "whatsapp", conversacionId: CONV, hasta }), {});
  const opciones = () => buscarElementos(pantalla.arbol(), DropdownMenuItem);
  return {
    ...pantalla,
    pedidas,
    sucesos,
    memoria,
    opciones,
    /** Llego otro, y el hilo se pinto con el. */
    llega: (cuando: string) => { hasta = cuando; },
    preguntar: async () => {
      if (cual === "mensaje") await pantalla.tocar("Borrar mensaje");
      else (opciones()[0]?.props?.onSelect as () => void)();
      return pregunta();
    },
    pregunta,
  };
  function pregunta(): Pregunta | undefined {
    const [una] = buscarElementos(pantalla.arbol(), ConfirmacionCuenta);
    return una?.props as unknown as Pregunta | undefined;
  }
}

test("antes de borrar se pregunta, y se dice que en la otra app sigue; echarse para atras no borra nada", async () => {
  for (const [cual, titulo] of [["mensaje", "¿Borrar este mensaje?"], ["conversacion", "¿Borrar esta conversación?"]] as const) {
    const pantalla = await montar(cual);
    assert.equal(pantalla.pregunta(), undefined);
    const pregunta = await pantalla.preguntar();
    assert.ok(pregunta);
    assert.deepEqual([pregunta.titulo, pregunta.confirmar, pregunta.pendiente], [titulo, "Borrar", false]);
    assert.equal(pregunta.descripcion, "Se borra solo en VICINO y no se puede recuperar. En la app de la otra persona sigue.");
    pregunta.onClose();
    assert.equal(pantalla.pregunta(), undefined);
    assert.deepEqual([pantalla.pedidas, pantalla.sucesos], [[], []]);
  }
});

test("la pregunta de un mensaje dice cual es, y su boton se oye con lo que dice el mensaje", async () => {
  const pantalla = await montar("mensaje");
  const [boton] = buscarElementos(pantalla.arbol(), "button");
  assert.equal(boton?.props?.["aria-describedby"], "mensaje-1");
  assert.match(String(boton?.props?.className), /(?:^| )h-11 w-11(?: |$)/, "el dedo le atina");
  assert.match(textoDe((await pantalla.preguntar())?.children), /¿Tienen conchas\?/);
});

test("de lo que no se envio no dice que sigue en la otra app, y de lo que quedo sin confirmar no lo asegura", async () => {
  const soloAqui = "Se borra solo en VICINO y no se puede recuperar.";
  for (const [estado, dice] of [
    ["fallido", soloAqui],
    ["pendiente", `${soloAqui} Si llegó, en la app de la otra persona sigue.`],
    ...["recibido", "enviado", "entregado", "leido"].map((llego) => [llego, `${soloAqui} En la app de la otra persona sigue.`]),
  ]) assert.equal((await (await montar("mensaje", undefined, estado)).preguntar())?.descripcion, dice, estado);
});

test("al confirmar borra ese mensaje, lo dice, y ya no hay boton para borrarlo otra vez", async () => {
  const pantalla = await montar("mensaje");
  await (await pantalla.preguntar())?.onConfirmar();
  assert.deepEqual(pantalla.pedidas, [["mensaje", { red: "instagram", conversacionId: CONV, mensajeId: MENSAJE }]]);
  assert.deepEqual(pantalla.sucesos, ["se vuelve a pedir /api/session/chats", "bien: Mensaje borrado."]);
  assert.deepEqual([pantalla.botones(), pantalla.pregunta()], [[], undefined]);
});

test("al borrar la conversacion se va su borrador, se sale a la lista y no se vuelve a ver lo de atras", async () => {
  const pantalla = await montar("conversacion");
  assert.deepEqual(pantalla.opciones().map(textoDe), ["Borrar conversación"]);
  await (await pantalla.preguntar())?.onConfirmar();
  assert.deepEqual(pantalla.pedidas, [["conversacion", { red: "whatsapp", conversacionId: CONV, hasta: alMinuto(1) }]]);
  assert.deepEqual(pantalla.sucesos, [
    "se vuelve a pedir /api/session/chats",
    `borrador ${CONV} {"texto":"","envio":null}`,
    "bien: Conversación borrada.",
    "va a /chat",
  ]);
  assert.equal(pantalla.pregunta()?.pendiente, true, "la pregunta tapa el hilo, que ya no existe, hasta salir de el");
});

test("la conversacion se borra hasta lo que se veia al preguntar: lo que llega con la pregunta puesta no lo ha visto nadie", async () => {
  const pantalla = await montar("conversacion");
  assert.equal(pantalla.opciones().length, 1, "ya se estaba viendo");
  pantalla.llega(alMinuto(2));
  await pantalla.preguntar();
  pantalla.llega(alMinuto(3));
  await pantalla.pregunta()?.onConfirmar();
  assert.deepEqual(pantalla.pedidas, [["conversacion", { red: "whatsapp", conversacionId: CONV, hasta: alMinuto(2) }]]);
});

test("la conversacion borrada se quita de la lista que ya estaba en memoria, sin esperar al servidor; si no se borro, sigue", async () => {
  const otra = { id: "otra", ultimo_mensaje_texto: "Gracias" };
  const suya = { id: CONV, ultimo_mensaje_texto: "Vivo en la esquina" };
  const lista = (donde: "whatsapp" | "redes", conversaciones: unknown[]) =>
    ({ visibleChats: [{ id: "chat" }], siguiente: null, whatsapp: null, redes: null, [donde]: { conversaciones, error: false } });
  for (const donde of ["whatsapp", "redes"] as const) {
    for (const [borrar, quedan] of [[async () => ({ ok: true as const }), [otra]], [async () => ({ error: "No se pudo" }), [otra, suya]]] as const) {
      const pantalla = await montar("conversacion", borrar);
      pantalla.memoria.seed(LISTA, lista(donde, [otra, suya]), "render");
      await (await pantalla.preguntar())?.onConfirmar();
      assert.deepEqual(pantalla.memoria.snapshot(LISTA).data, lista(donde, [...quedan]));
      pantalla.memoria.clear();
    }
  }
});

test("si no se pudo, lo dice y se puede volver a intentar; si se corto, no dice que fallo", async () => {
  const cortada = async () => { throw new TypeError("Failed to fetch"); };
  const conError = async () => ({ error: "Ese mensaje se está enviando. Espera un momento." });
  for (const [borrar, dice] of [[conError, "mal: Ese mensaje se está enviando. Espera un momento."], [cortada, NO_SE_SABE]] as const) {
    const pantalla = await montar("mensaje", borrar);
    await (await pantalla.preguntar())?.onConfirmar();
    assert.deepEqual(pantalla.sucesos, [dice]);
    assert.deepEqual([pantalla.botones(), pantalla.pregunta()], [["Borrar mensaje"], undefined]);
  }
});

test("si nadie contesta, a los 20 segundos se puede volver a intentar; mientras, la pregunta espera", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pantalla = await montar("mensaje", () => new Promise(() => {}));
  const espera = (await pantalla.preguntar())?.onConfirmar();
  assert.equal(pantalla.pregunta()?.pendiente, true);
  t.mock.timers.tick(20_000);
  await espera;
  assert.deepEqual([pantalla.sucesos, pantalla.pregunta()], [[NO_SE_SABE], undefined]);
});

test("el foco regresa al boton; ya borrado, a su hueco, que lo dice", async () => {
  const pantalla = await montar("mensaje");
  const enfocados: string[] = [];
  const algo = (nombre: string) => ({ focus: () => void enfocados.push(nombre) });
  const ref = () => buscarElementos(pantalla.arbol(), "button")[0]?.props?.ref as { current: unknown };
  ref().current = { ...algo("boton"), closest: (cual: string) => (cual === "li" ? algo("hueco") : null) };
  const pregunta = await pantalla.preguntar();
  pregunta?.restaurarFoco();
  const suBoton = ref();
  await pregunta?.onConfirmar();
  // React suelta la referencia al quitar el boton.
  suBoton.current = null;
  pregunta?.restaurarFoco();
  assert.deepEqual(enfocados, ["boton", "hueco"]);

  const deLaConversacion = await montar("conversacion");
  const [menu] = buscarElementos(deLaConversacion.arbol(), "button");
  assert.equal(menu?.props?.["aria-label"], "Opciones de la conversación");
  (menu.props.ref as { current: unknown }).current = algo("menu");
  (await deLaConversacion.preguntar())?.restaurarFoco();
  assert.equal(enfocados.at(-1), "menu");
});
