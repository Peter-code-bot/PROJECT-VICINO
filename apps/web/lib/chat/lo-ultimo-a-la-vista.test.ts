/**
 * El chat se abre en lo último y ahí se queda mientras terminan de cargar las tarjetas de venta y de pago, sin
 * moverle la pantalla a quien ya subió a leer. La pantalla es la real; el navegador, uno de mentira que mide.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { textoDe } from "../pruebas/pintar-cliente";
import * as reconciliar from "../realtime/reconciliar-chat";

type Modulo = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type Props = Parameters<Modulo["ChatWindow"]>[0];
type Mensaje = Props["initialMessages"][number];
type Cambio = { eventType: string; new: object };
type Efecto = { n: number; efecto: () => unknown; deps?: unknown[] };
type Nodo = { type?: unknown; props?: Record<string, unknown> & { ref?: { current: unknown }; className?: string; style?: object } };

const nada = () => {};
const BotonVolverAPedir = () => null;
const asentar = async () => {
  for (let n = 0; n < 5; n++) await new Promise((listo) => setImmediate(listo));
};
const mensaje = (id: string, minuto: number): Mensaje => ({
  id, chat_id: "c1", autor_id: "u2", texto: id, attachments: [], created_at: `2026-12-22T10:0${minuto}:00+00:00`,
  leido_por_comprador: true, leido_por_vendedor: true,
});
const PROPS: Props = {
  chatId: "c1", currentUserId: "u1", isBuyer: true, otherUser: null, product: null, productRevision: 0,
  initialMessages: [mensaje("m0", 0)], initialSaleConfirmations: [], deletedAt: null,
};
const ROUTER = { refresh: nada, push: nada };

/**
 * `nuevos`: lo que llegó entre que el servidor armó la página y se abrió. `vista`: donde se quedó al ir a la publicación.
 * `mide`: el alto de la conversación. `sube`: a dónde se va la persona antes de que el navegador avise que ya se bajó.
 */
async function abrirChat({ iniciales = PROPS.initialMessages, operaciones = [], nuevos = [], vista, mide = 2000, sube }: {
  iniciales?: Mensaje[]; operaciones?: object[]; nuevos?: Mensaje[]; vista?: { scrollTop: number }; mide?: number; sube?: number;
} = {}) {
  const servidor = { mensajes: [...iniciales, ...nuevos] };
  let mensajes = iniciales;
  const oyentes: Array<{ evento: string; tabla: string; cb: (cambio: Cambio) => void }> = [];

  // La conversación, más alta que su caja. Como en el navegador: no se pasa del final, bajar con animación toma un
  // rato y moverla de golpe corta la animación.
  let arriba = 0;
  let movida = false;
  let animacion: number | null = null;
  const movimientos: Array<{ como: "de golpe" | "animado"; a: number }> = [];
  const mover = (a: number, como: "de golpe" | "animado") => {
    const queda = Math.max(0, Math.min(a, lista.scrollHeight - lista.clientHeight));
    if (queda === arriba) return;
    movida = true;
    arriba = queda;
    movimientos.push({ como, a: queda });
  };
  const lista = {
    style: {} as { scrollPaddingBottom?: string },
    scrollHeight: mide,
    clientHeight: 500,
    get scrollTop() { return arriba; },
    set scrollTop(a: number) { animacion = null; mover(a, "de golpe"); },
    getBoundingClientRect: () => ({ top: 0, bottom: lista.clientHeight }),
    // Un mensaje a la vista, 1 600 px abajo del principio.
    querySelectorAll: () => [{ dataset: { messageId: "m0" }, getBoundingClientRect: () => ({ top: 1600 - arriba, bottom: 1640 - arriba }) }],
  };
  const hueco = {
    style: { height: "" },
    scrollIntoView: ({ behavior }: { behavior?: string } = {}) => {
      if (behavior === "smooth") animacion = lista.scrollHeight - lista.clientHeight;
      else lista.scrollTop = lista.scrollHeight;
    },
  };
  const contenido = {};
  /** Hasta qué mensaje se le ha dicho a la otra persona que se leyó. */
  let leido = "";
  /** Con qué se piden los mensajes de antes. */
  let paginacion: { prepend?: boolean; getKey?: (m: Mensaje) => string } = {};
  const compositor = { getBoundingClientRect: () => ({ height: 64 }) };
  const medidos: Array<{ avisar: () => void; cosas: unknown[] }> = [];

  const memoria: unknown[] = [];
  let turno = 0;
  let deEntrada: Efecto[] = [];
  let efectos: Efecto[] = [];
  const recordar = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const iguales = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.every((dep, i) => Object.is(dep, b[i]));
  /** Lo guarda mientras no cambie lo que mira. */
  const memorizar = (crear: () => unknown, deps?: unknown[]) => {
    const n = turno++;
    const previo = memoria[n] as { valor: unknown; deps?: unknown[] } | undefined;
    if (!previo || !iguales(deps, previo.deps)) memoria[n] = { valor: crear(), deps };
    return (memoria[n] as { valor: unknown }).valor;
  };
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? v(previo) : v);
  const ponerMensajes = (v: unknown) => { mensajes = valorDe(v, mensajes) as Mensaje[]; };
  const canal = {
    on: (_tipo: string, filtro: { event: string; table: string }, cb: (cambio: Cambio) => void) => {
      oyentes.push({ evento: filtro.event, tabla: filtro.table, cb });
      return canal;
    },
    subscribe: () => canal,
  };
  const conOyentes = { addEventListener: nada, removeEventListener: nada };
  const { ChatWindow } = await cargarReal<Modulo>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    globales: {
      window: conOyentes, document: { ...conOyentes, visibilityState: "visible" }, navigator: { onLine: true },
      requestAnimationFrame: (cb: () => void) => void setImmediate(cb),
      ResizeObserver: class {
        cosas: unknown[] = [];
        constructor(avisar: () => void) { medidos.push({ avisar, cosas: this.cosas }); }
        observe(cosa: unknown) { this.cosas.push(cosa); }
        disconnect() { this.cosas.length = 0; }
      },
    },
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = recordar(() => valorDe(inicial));
          return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
        },
        useRef: (inicial: unknown) => memoria[recordar(() => ({ current: inicial }))],
        useMemo: memorizar,
        useCallback: (fn: unknown, deps?: unknown[]) => memorizar(() => fn, deps),
        useLayoutEffect: (efecto: () => unknown, deps?: unknown[]) => void deEntrada.push({ n: turno++, efecto, deps }),
        useEffect: (efecto: () => unknown, deps?: unknown[]) => void efectos.push({ n: turno++, efecto, deps }),
        useTransition: () => [false, (fn: () => unknown) => void fn()],
      },
      "next/navigation": { useRouter: () => ROUTER },
      "@/lib/chat/view-state": {
        readChatViewState: () => vista && { draft: "", view: { expanded: [], historyOpen: false, history: { ids: [], cursor: null }, ...vista } },
        forgetChatViewState: nada, saveChatDraft: nada, saveChatViewState: nada,
      },
      "@/hooks/use-visible-chat-read": { useVisibleChatRead: (_chat: string, _yo: string, hasta: string) => { leido = hasta; } },
      "@/hooks/use-respuestas-rapidas": { useRespuestasRapidas: () => ({ sugeridas: [], indice: 0 }) },
      "@/hooks/use-infinite-cursor": { useInfiniteCursor: (con: typeof paginacion) => { paginacion = con; return { items: mensajes, appendLive: nada, removeItem: nada, setItems: ponerMensajes, loadMore: nada }; } },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: "ready", updateLive: nada, applySnapshot: nada, failed: nada }) },
      "@/hooks/use-chat-operations": { useChatOperations: () => ({ operations: operaciones, history: [], nextCursor: null, error: null, refresh: nada }) },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ porVenta: new Map(), refrescar: nada }) },
      "@/lib/supabase/client": { createClient: () => ({ channel: () => canal }) },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({
          registrar: (_nombre: string, crear: (i: { vigente: () => boolean }) => unknown) => { crear({ vigente: () => true }); return nada; },
          reintentar: nada,
        }),
        refrescoCoalescido: (leer: () => Promise<void>) => ({ solicitar: () => void leer(), cancelar: nada }),
      },
      "@/lib/realtime/recuperacion-conexion": {
        recuperacionConexion: () => ({ esperando: nada, estado: nada, pausar: nada, reintentar: nada, confirmada: nada, falloConsulta: nada, cancelar: nada }),
      },
      "@/lib/net/reintento-solo": { reintentoSolo: () => ({ fallo: nada, exito: nada, parar: nada }) },
      "@/lib/realtime/reconciliar-chat": {
        ...reconciliar,
        recuperarVentasChat: async () => [],
        reconciliarChat: async () => ({
          denied: false, messages: [...servidor.mensajes], cursor: reconciliar.ultimoConfirmado(servidor.mensajes),
          intervalo: null, deletedAt: null, activeProduct: { product: null, revision: 0 },
        }),
      },
      "@/lib/chat/attachments": { CHAT_BUCKET: "chat", leerAdjuntos: () => [], subirAdjuntos: nada },
      "./venta-vencida": { AvisoDeVenta: () => null, BotonVolverAPedir },
    },
    aislarEntrada: { reales: ["@/hooks/use-seguir-lo-ultimo", "@/lib/chat/borrador-guardado", "@/lib/chat/envio-sin-confirmar", "@/lib/chat/operations", "@/lib/chat/producto-activo", "@/lib/chat/venta-vencida", "@/lib/perfil/confianza", "@/lib/utils"] },
  });

  const correr = (cola: Efecto[]) => {
    for (const { n, efecto, deps } of cola) {
      const previo = memoria[n] as { deps?: unknown[]; limpiar?: unknown } | undefined;
      if (previo && iguales(deps, previo.deps)) continue;
      if (typeof previo?.limpiar === "function") previo.limpiar();
      memoria[n] = { deps, limpiar: efecto() };
    }
  };
  const cajaDeLaLista = (arbol: unknown) => (buscarElementos(arbol, "div") as Nodo[]).find((d) => /overflow-y-auto/.test(String(d.props?.className)));
  /** Lo que se mide de la lista: sus mensajes. */
  const loQueSeMide = (arbol: unknown) => (buscarElementos(cajaDeLaLista(arbol)?.props?.children, "div") as Nodo[]).find((d) => d.props?.ref && !d.props.style);
  let alPintar: number | null = null;
  /** Una vuelta de React: pinta, pone cada pedazo en su ref y corre los efectos que cambiaron. */
  const pintar = () => {
    turno = 0;
    deEntrada = [];
    efectos = [];
    const arbol = ChatWindow({ ...PROPS });
    const poner = (d: Nodo | undefined, cosa: object) => { if (d?.props?.ref) d.props.ref.current = cosa; };
    const conRef = (buscarElementos(arbol, "div") as Nodo[]).filter((d) => d.props?.ref);
    poner(cajaDeLaLista(arbol), lista);
    poner(loQueSeMide(arbol), contenido);
    poner(conRef.find((d) => d.props?.style), hueco);
    poner(conRef.find((d) => /bottom-0 z-10/.test(String(d.props?.className))), compositor);
    correr(deEntrada);
    alPintar ??= arriba;
    correr(efectos);
    return arbol;
  };
  const alLista = (evento: string, dato: object = {}) => (cajaDeLaLista(pintar())?.props?.[evento] as ((e: object) => void) | undefined)?.(dato);
  const avisarSiSeMovio = () => { if (movida) { movida = false; alLista("onScroll"); } };
  let alto = { contenido: lista.scrollHeight, lista: lista.clientHeight };
  const medir = () => {
    const cambiaron: unknown[] = [alto.contenido !== lista.scrollHeight && contenido, alto.lista !== lista.clientHeight && lista];
    alto = { contenido: lista.scrollHeight, lista: lista.clientHeight };
    for (const { avisar, cosas } of medidos) if (cosas.some((cosa) => cambiaron.includes(cosa))) avisar();
  };
  const animar = (avance: number) => { if (animacion !== null) mover(arriba + Math.ceil((animacion - arriba) * avance), "animado"); };
  /** Un cuadro del navegador: avisa de lo que se movió y de lo que cambió de tamaño, y sigue con la animación. */
  const cuadro = (cargaAMedias = 0) => {
    avisarSiSeMovio();
    medir();
    animar(0.5);
    avisarSiSeMovio();
    lista.scrollHeight += cargaAMedias;
    medir();
    animar(1);
    animacion = null;
    avisarSiSeMovio();
  };
  const seVen = (...ids: string[]) => {
    const arbol = pintar();
    for (const id of ids) assert.equal(buscarPorProp(arbol, "data-message-id", id).length, 1, `no se pinta ${id}`);
  };

  pintar();
  // Al empezar a medir, el navegador avisa una vez de cada cosa.
  for (const { avisar, cosas } of medidos) if (cosas.length > 0) avisar();
  await asentar();
  if (nuevos.length > 0) lista.scrollHeight += 60 * nuevos.length;
  seVen(...servidor.mensajes.map((m) => m.id));
  if (sube !== undefined) lista.scrollTop = sube;
  cuadro();
  return {
    movimientos,
    /** Dónde estaba la lista la primera vez que se vio. */
    alPintar,
    arriba: () => arriba,
    /** Lo que se aparta abajo al traer algo a la vista. */
    margenAbajo: () => lista.style.scrollPaddingBottom,
    /** Lo que falta por bajar para ver lo último. */
    falta: () => lista.scrollHeight - lista.clientHeight - arriba,
    /** La fila de un mensaje, si es parte de lo que se mide. */
    medida: (id: string) => buscarPorProp(loQueSeMide(pintar())?.props?.children, "data-message-id", id)[0],
    /** El botón «Mensaje nuevo», si se ofrece. */
    avisoDeNuevo: () => (buscarElementos(pintar(), "button") as Nodo[]).find((b) => textoDe(b).includes("Mensaje nuevo")),
    leidoHasta: () => { pintar(); pintar(); return leido; },
    paginacion,
    /** Algo de la conversación termina de cargar. */
    crece: (cuanto: number) => { lista.scrollHeight += cuanto; pintar(); cuadro(); },
    /** Algo termina de cargar, la lista baja a verlo, y la persona ya se va a otra altura. */
    creceYSube: (cuanto: number, a: number) => {
      lista.scrollHeight += cuanto;
      pintar();
      avisarSiSeMovio();
      medir();
      lista.scrollTop = a;
      cuadro();
    },
    /** Se abre el teclado del teléfono, o se cierra. */
    alto: (cuanto: number) => { lista.clientHeight = cuanto; mover(arriba, "de golpe"); cuadro(); },
    irA: (a: number) => { lista.scrollTop = a; cuadro(); },
    tocar: (que: string) => alLista("onClick", { target: { closest: (cuales: string) => (cuales.split(", ").includes(que) ? {} : null) } }),
    /** Llega en vivo un mensaje de la otra persona, que mide 60. `cargaAMedias`: lo que crece mientras se baja a verlo. */
    llega: async (m: Mensaje, cargaAMedias = 0) => {
      servidor.mensajes.push(m);
      oyentes.findLast((o) => o.tabla === "messages" && o.evento === "INSERT")?.cb({ eventType: "INSERT", new: m });
      await asentar();
      lista.scrollHeight += 60;
      seVen(m.id);
      cuadro(cargaAMedias);
    },
    /** Se vuelve de otra pestaña y se lee lo que llegó mientras tanto. */
    vuelve: async (...llegaron: Mensaje[]) => {
      servidor.mensajes.push(...llegaron);
      oyentes.findLast((o) => o.tabla === "chats")?.cb({ eventType: "UPDATE", new: {} });
      await asentar();
      lista.scrollHeight += 60 * llegaron.length;
      seVen(...llegaron.map((m) => m.id));
      cuadro();
    },
  };
}

test("el chat se abre en lo último, y ahí sigue cuando las tarjetas terminan de cargar", async () => {
  const chat = await abrirChat();
  assert.equal(chat.alPintar, 1500, "desde que se ve, y sin mensajes anteriores que traer");
  assert.equal(chat.falta(), 0);
  assert.equal(chat.movimientos.length, 1);
  chat.crece(480);
  assert.equal(chat.falta(), 0, "la venta");
  chat.crece(168);
  assert.equal(chat.falta(), 0, "y su pago, que llega después");
});

test("al subir por los anteriores, el que ya estaba en la pantalla se reconoce y no se pinta otra vez", async () => {
  // El tiempo real puede traer de golpe mensajes que la página de antes también trae.
  const { paginacion } = await abrirChat();
  assert.equal(paginacion.prepend, true);
  assert.equal(paginacion.getKey?.(mensaje("m0", 0)), "m0");
});

test("a quien ya subió a leer no se le mueve la pantalla; si vuelve abajo, otra vez sigue lo último", async () => {
  const chat = await abrirChat();
  chat.irA(700);
  chat.crece(480);
  assert.equal(chat.arriba(), 700);
  chat.irA(1200);
  chat.crece(100);
  assert.equal(chat.arriba(), 1200, "bajar un poco no es volver al final");
  chat.irA(2080);
  chat.crece(168);
  assert.equal(chat.falta(), 0);
});

test("quien sube de un salto apenas baja la lista se queda donde subió, al abrir y al cargar una tarjeta", async () => {
  // Con la tecla Inicio, la barra o el lector de pantalla. El navegador avisa del movimiento cuando ya hubo dos.
  const alAbrir = await abrirChat({ sube: 40 });
  alAbrir.crece(480);
  assert.equal(alAbrir.arriba(), 40);

  const alCargar = await abrirChat();
  alCargar.creceYSube(480, 1700);
  alCargar.crece(168);
  assert.equal(alCargar.arriba(), 1700);
});

test("lo que se abre con un toque se despliega donde se tocó; tocar un mensaje no cuenta", async () => {
  const chat = await abrirChat();
  chat.tocar("p");
  chat.crece(100);
  assert.equal(chat.falta(), 0);
  chat.tocar("button");
  chat.crece(500);
  assert.equal(chat.falta(), 500, "un formulario largo se empieza a leer por arriba");
});

test("el aviso de una venta vencida y su botón también son de la conversación: al cargar, se sigue en lo último", async () => {
  const vencida: Mensaje = { ...mensaje("vencida", 1), message_type: "venta_vencida", sale_confirmation_id: "v1" };
  const venta = { id: "v1", saleId: "v1", intentMessageId: null, status: "expired", productId: "taza", product: { id: "taza" }, createdAt: "2026-12-20T10:00:00.000Z" };
  const chat = await abrirChat({ iniciales: [mensaje("m0", 0), vencida], operaciones: [venta] });
  const conBoton = buscarElementos(chat.medida("vencida")?.children, BotonVolverAPedir);
  assert.equal(conBoton.length, 1, "el aviso con su botón está dentro de lo que se mide");
  chat.crece(56);
  assert.equal(chat.falta(), 0);
  chat.tocar("button");
  chat.crece(90);
  assert.equal(chat.falta(), 90, "si dice por qué no se pudo, se lee donde se tocó");
});

test("un mensaje nuevo baja con su animación, y lo que cargue detrás de él no lo deja a medias", async () => {
  const chat = await abrirChat();
  chat.tocar("button");
  chat.crece(500);
  chat.movimientos.length = 0;
  await chat.llega(mensaje("m1", 1));
  assert.equal(chat.falta(), 0);
  assert.deepEqual([...new Set(chat.movimientos.map((m) => m.como))], ["animado"]);
  chat.crece(168);
  assert.equal(chat.falta(), 0, "la tarjeta carga cuando ya se bajó");
  chat.tocar("button");
  await chat.llega(mensaje("m2", 2), 480);
  assert.equal(chat.falta(), 0, "o a media bajada");
});

test("leyendo mensajes viejos, uno nuevo no se lleva la pantalla; ya abajo, otra vez se sigue", async () => {
  const chat = await abrirChat();
  chat.irA(300);
  await chat.llega(mensaje("m1", 1));
  assert.equal(chat.arriba(), 300);
  chat.crece(168);
  assert.equal(chat.arriba(), 300, "tampoco cuando carga su tarjeta");
  assert.ok(chat.avisoDeNuevo(), "se le avisa que hay uno nuevo");
  assert.equal(chat.leidoHasta(), "m0", "y todavía no cuenta como leído");
  chat.irA(5000);
  assert.equal(chat.avisoDeNuevo(), undefined, "ya lo vio");
  assert.equal(chat.leidoHasta(), "m1");
  await chat.llega(mensaje("m2", 2));
  assert.equal(chat.falta(), 0);
  assert.equal(chat.avisoDeNuevo(), undefined);
});

test("tocar «Mensaje nuevo» baja a verlo, con todo lo que cargue detrás", async () => {
  const chat = await abrirChat();
  chat.irA(300);
  await chat.llega(mensaje("m1", 1));
  chat.movimientos.length = 0;
  (chat.avisoDeNuevo()!.props!.onClick as () => void)();
  chat.crece(0);
  assert.equal(chat.falta(), 0);
  assert.deepEqual([...new Set(chat.movimientos.map((m) => m.como))], ["animado"]);
  assert.equal(chat.avisoDeNuevo(), undefined);
  chat.crece(168);
  assert.equal(chat.falta(), 0, "y su tarjeta, que carga cuando ya se bajó");
});

test("lo que uno mismo escribe desde otro teléfono no se anuncia como mensaje nuevo", async () => {
  const chat = await abrirChat();
  chat.irA(300);
  await chat.llega({ ...mensaje("m1", 1), autor_id: "u1" });
  assert.equal(chat.arriba(), 300);
  assert.equal(chat.avisoDeNuevo(), undefined);
});

test("quien volvió a donde iba leyendo, de la publicación o de otra pestaña, tampoco es llevado al final", async () => {
  const deLaPublicacion = await abrirChat({ vista: { scrollTop: 300 } });
  await deLaPublicacion.llega(mensaje("m1", 1));
  assert.equal(deLaPublicacion.arriba(), 300);
  assert.ok(deLaPublicacion.avisoDeNuevo());

  const deOtraPestana = await abrirChat();
  const antes = deOtraPestana.arriba();
  await deOtraPestana.vuelve(mensaje("m1", 1), mensaje("m2", 2), mensaje("m3", 3));
  await deOtraPestana.llega(mensaje("m4", 4));
  assert.equal(deOtraPestana.arriba(), antes);
});

test("a un par de renglones del final todavía se baja a ver el que llega", async () => {
  const chat = await abrirChat();
  chat.irA(1420);
  await chat.llega(mensaje("m1", 1));
  assert.equal(chat.falta(), 0);
});

test("al volver de otra pestaña se lee desde donde se iba: lo que llegó queda abajo", async () => {
  const chat = await abrirChat();
  const antes = chat.arriba();
  await chat.vuelve(mensaje("m1", 1), mensaje("m2", 2));
  assert.equal(chat.arriba(), antes);
  assert.ok(chat.avisoDeNuevo(), "se le avisa que hay algo abajo");
  chat.crece(168);
  assert.equal(chat.arriba(), antes, "tampoco cuando carga lo demás");
});

test("si la conversación cabe en la pantalla, lo que llegó mientras tanto ya se ve: no se anuncia", async () => {
  const chat = await abrirChat({ mide: 300 });
  await chat.vuelve(mensaje("m1", 1));
  assert.equal(chat.avisoDeNuevo(), undefined);
  assert.equal(chat.leidoHasta(), "m1");
});

test("al volver sin nada nuevo sigue en lo último, y el siguiente mensaje no da un brinco", async () => {
  const chat = await abrirChat();
  await chat.vuelve();
  chat.crece(480);
  assert.equal(chat.falta(), 0);
  assert.equal(chat.avisoDeNuevo(), undefined);
  const antes = chat.arriba();
  chat.movimientos.length = 0;
  await chat.llega(mensaje("m1", 1));
  assert.equal(chat.falta(), 0);
  assert.ok(chat.movimientos.every((m) => m.a >= antes), `se fue para arriba: ${JSON.stringify(chat.movimientos)}`);
});

test("lo que llegó mientras se abría la página también se ve al abrir", async () => {
  const chat = await abrirChat({ nuevos: [mensaje("m1", 1)] });
  assert.equal(chat.falta(), 0);
  chat.crece(480);
  assert.equal(chat.falta(), 0);
});

test("al volver de la publicación se queda donde estaba, aunque eso no quepa hasta que cargan las tarjetas", async () => {
  const cerca = await abrirChat({ vista: { scrollTop: 300 } });
  assert.equal(cerca.arriba(), 300);
  cerca.crece(480);
  assert.equal(cerca.arriba(), 300);

  const lejos = await abrirChat({ vista: { scrollTop: 1700 } });
  assert.equal(lejos.falta(), 0, "de entrada, hasta donde alcanza");
  lejos.crece(480);
  assert.equal(lejos.arriba(), 1700);
  lejos.crece(168);
  assert.equal(lejos.arriba(), 1700);
});

test("lo que se trae a la vista no queda debajo de la caja de texto, que flota sobre la lista", async () => {
  const chat = await abrirChat();
  assert.equal(chat.margenAbajo(), "64px");
});

test("al abrirse el teclado lo último queda encima de él; leyendo más arriba, nada se mueve", async () => {
  const chat = await abrirChat();
  chat.alto(220);
  assert.equal(chat.falta(), 0);
  chat.alto(500);
  assert.equal(chat.falta(), 0);
  chat.irA(700);
  chat.alto(220);
  assert.equal(chat.arriba(), 700);
});
