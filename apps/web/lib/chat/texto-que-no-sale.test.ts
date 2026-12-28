import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../pruebas/cargar-real";
import { textoDe } from "../pruebas/pintar-cliente";
import * as reconciliar from "../realtime/reconciliar-chat";
import { crearAlmacenFalso } from "../cuentas/pruebas-entorno";

type Modulo = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type Props = Parameters<Modulo["ChatWindow"]>[0];
type Mensaje = Props["initialMessages"][number];
type Enviar = (chatId: string, texto: string, adjuntos: Array<{ path: string }>) => Promise<object>;
type Cambio = { eventType: string; new: object };

const nada = () => {};
const Palomita = () => null;
const FotoDelProducto = () => null;
const HojaDeFicha = () => null;
const BotonDeFicha = () => null;
const SelloVerificado = () => null;
/** El interruptor de las etiquetas mientras dura una prueba. */
const conFichas = (contexto: { after: (fn: () => void) => void }, valor: string | undefined) => {
  const BANDERA = "NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE";
  const antes = process.env[BANDERA];
  const poner = (v: string | undefined) => { if (v === undefined) delete process.env[BANDERA]; else process.env[BANDERA] = v; };
  poner(valor);
  contexto.after(() => poner(antes));
};
const PROPS: Props = {
  chatId: "c1",
  currentUserId: "u1",
  isBuyer: true,
  otherUser: { id: "u2", nombre: "Ana", foto: null, trust_level: "nuevo" },
  product: null,
  productRevision: 0,
  initialMessages: [],
  initialSaleConfirmations: [],
  deletedAt: null,
};
// Con setImmediate: el reloj de los envios se para en algunas pruebas.
const asentar = async () => {
  for (let n = 0; n < 5; n++) await new Promise((listo) => setImmediate(listo));
};

/**
 * La pantalla del chat con su envio y su tiempo real de verdad, y memoria entre una
 * vuelta y otra. `servidor` es lo que hay guardado: lo que trae cualquier relectura.
 */
async function abrirChat(enviar: Enviar, iniciales: Mensaje[] = [], subir = async () => {}, product: Props["product"] = null, vista?: object, rapidas: object[] = [], quien: Partial<Props> = {}, enLaPestana?: object, tecleado = "") {
  const borradas: string[] = [];
  const subidas: string[] = [];
  /** El id del mensaje al que se fue el foco. */
  const enfocados: string[] = [];
  const avisos = espia<[string, object?]>();
  const servidor = { mensajes: [...iniciales], falla: false };
  /** Los pedazos de la pantalla que se miden o se mueven. */
  const caja = { value: tecleado, style: { height: "" }, scrollHeight: 36 };
  /** La conversacion, abierta en lo ultimo. */
  const lista = { style: {} as { scrollPaddingBottom?: string }, scrollHeight: 1000, clientHeight: 500, scrollTop: 500, querySelectorAll: () => [] };
  const compositor = { alto: 64, getBoundingClientRect: () => ({ height: compositor.alto }) };
  const hueco = { style: { height: "" }, scrollIntoView: () => { bajadas++; } };
  let bajadas = 0;
  let punteroFino = true;
  const oyentes: Array<{ evento: string; tabla: string; cb: (cambio: Cambio) => void }> = [];
  const memoria: unknown[] = [];
  let efectos: Array<() => unknown> = [];
  /** Donde guarda `memoria` cada useLayoutEffect. */
  const deEntrada = new Set<number>();
  /** Los de la primera pintada esperan a que la caja y lo demas ya esten en la pantalla, como en React. */
  const alMontar: Array<() => void> = [];
  let enPantalla = false;
  let turno = 0;
  const recordar = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? v(previo) : v);
  let mensajes = iniciales;
  const ponerMensajes = (v: unknown) => { mensajes = valorDe(v, mensajes); };
  const canal = {
    on: (_tipo: string, filtro: { event: string; table: string }, cb: (cambio: Cambio) => void) => {
      oyentes.push({ evento: filtro.event, tabla: filtro.table, cb });
      return canal;
    },
    subscribe: () => canal,
  };
  /** La relectura de los ultimos mensajes propios, con los filtros y las columnas que se le pidan. */
  const consulta = (filtros: Record<string, unknown> = {}, columnas: string[] = []) => ({
    select: (pedidas: string) => consulta(filtros, pedidas.split(", ")),
    eq: (campo: string, valor: unknown) => consulta({ ...filtros, [campo]: valor }, columnas),
    order: () => consulta(filtros, columnas),
    limit: async () => servidor.falla
      ? { data: null, error: { message: "TypeError: Failed to fetch" } }
      : { data: servidor.mensajes.filter((m) => Object.entries(filtros).every(([campo, valor]) => m[campo as keyof Mensaje] === valor))
        .map((m) => Object.fromEntries(Object.entries(m).filter(([campo]) => columnas.includes(campo)))).reverse(), error: null },
  });
  const conOyentes = { addEventListener: nada, removeEventListener: nada };
  const matchMedia = (consulta: string) => ({ matches: consulta === "(pointer: fine)" && punteroFino });
  const { ChatWindow } = await cargarReal<Modulo>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    globales: { window: { ...conOyentes, matchMedia }, document: { ...conOyentes, visibilityState: "visible" }, navigator: { onLine: true }, requestAnimationFrame: nada },
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = recordar(() => valorDe(inicial));
          return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
        },
        useRef: (inicial: unknown) => memoria[recordar(() => ({ current: inicial }))],
        useMemo: (crear: () => unknown) => crear(),
        useCallback: (fn: unknown) => fn,
        useEffect: (efecto: () => unknown) => void efectos.push(efecto),
        // Corren de verdad, y como en React solo si cambio algo de lo que miran: uno guarda
        // los mensajes que se ven para cuando un envio falle; otro repone lo escrito al entrar.
        useLayoutEffect: (efecto: () => unknown, deps?: unknown[]) => {
          const n = turno++;
          const previo = memoria[n] as { deps?: unknown[]; limpiar: unknown } | undefined;
          if (deps && previo?.deps && deps.every((dep, i) => Object.is(dep, previo.deps?.[i]))) return;
          const correr = () => {
            if (typeof previo?.limpiar === "function") previo.limpiar();
            memoria[n] = { deps, limpiar: efecto() };
            deEntrada.add(n);
          };
          if (enPantalla) correr();
          else alMontar.push(correr);
        },
        useTransition: () => [false, (fn: () => unknown) => void fn()],
      },
      sonner: { toast: { error: avisos } },
      ...(vista ? { "@/lib/chat/view-state": vista } : {}),
      ...(enLaPestana ? { "@/lib/chat/borrador-guardado": enLaPestana } : {}),
      "lucide-react": { Check: Palomita, CheckCheck: Palomita },
      "./foto-del-producto": { FotoDelProducto },
      "@/lib/video-thumbnail": { posterUrl: (url: string) => url },
      "./ficha-de-cliente": { BotonDeFicha, HojaDeFicha },
      "@/components/shared/sello-verificado": { SelloVerificado },
      "../actions": { sendMessage: enviar },
      "@/hooks/use-infinite-cursor": {
        useInfiniteCursor: () => ({
          items: mensajes,
          appendLive: (m: Mensaje) => ponerMensajes([...mensajes, m]),
          removeItem: (es: (m: Mensaje) => boolean) => ponerMensajes(mensajes.filter((m) => !es(m))),
          setItems: ponerMensajes,
          loadMore: nada,
        }),
      },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: "ready", updateLive: nada, applySnapshot: nada, failed: nada }) },
      "@/hooks/use-chat-operations": { useChatOperations: () => ({ operations: [], history: [], nextCursor: null, refresh: nada }) },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ porVenta: new Map(), refrescar: nada }) },
      "@/lib/supabase/client": {
        createClient: () => ({
          channel: () => canal,
          from: (tabla: string) => tabla === "respuestas_rapidas"
            ? { select: () => ({ eq: async () => ({ data: rapidas, error: null }) }) }
            : consulta(),
          storage: { from: () => ({ remove: async (rutas: string[]) => borradas.push(...rutas) }) },
        }),
      },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({
          registrar: (_nombre: string, crear: (i: { vigente: () => boolean }) => unknown) => {
            crear({ vigente: () => true });
            return nada;
          },
          reintentar: nada,
        }),
        refrescoCoalescido: (leer: () => Promise<void>, alFallar: () => void) => ({ solicitar: () => void leer().catch(alFallar), cancelar: nada }),
      },
      // Las relecturas de la recuperacion las pide la prueba con `recuperar`.
      "@/lib/realtime/recuperacion-conexion": {
        recuperacionConexion: () => ({ esperando: nada, estado: nada, pausar: nada, reintentar: nada, confirmada: nada, falloConsulta: nada, cancelar: nada }),
      },
      "@/lib/net/reintento-solo": { reintentoSolo: () => ({ fallo: nada, exito: nada, parar: nada }) },
      "@/lib/realtime/reconciliar-chat": {
        ...reconciliar,
        recuperarVentasChat: async () => [],
        reconciliarChat: async () => {
          if (servidor.falla) throw new Error("sin red");
          return {
            denied: false, messages: servidor.mensajes, cursor: reconciliar.ultimoConfirmado(servidor.mensajes),
            intervalo: null, deletedAt: null, activeProduct: { product, revision: 0 },
          };
        },
      },
      "@/lib/chat/attachments": {
        CHAT_BUCKET: "chat",
        leerAdjuntos: (adjuntos: unknown) => adjuntos,
        subirAdjuntos: async (_cliente: unknown, _chat: unknown, _cuenta: unknown, fotos: File[]) => {
          await subir();
          subidas.push(...fotos.map((f) => f.name));
          return fotos.map((f) => ({ path: f.name, tipo: "image" }));
        },
      },
      "./photo-tray": { PhotoPickerButton: nada, PhotoTray: nada, admitirFotos: (ya: File[], nuevas: File[]) => ({ fotos: [...ya, ...nuevas], aviso: "" }) },
    },
    aislarEntrada: {
      reales: [
        "@vicino/shared", "@/lib/navigation/ruta-de-ficha", "@/hooks/use-optimistic-mutation", "@/lib/auth/con-tope", "@/lib/chat/borrador-guardado", "@/lib/chat/envio-sin-confirmar",
        "@/lib/chat/producto-activo", "@/lib/chat/sin-texto-del-fallo", "@/lib/nuevo-uuid", "@/lib/sin-lanzar", "@/lib/utils",
        "@/hooks/use-respuestas-rapidas", "@/lib/chat/respuestas-rapidas", "@/lib/chat/bandera-fichas", "@/lib/perfil/confianza", "@/lib/perfil/inicial-de-nombre", "@/hooks/use-seguir-lo-ultimo",
      ],
    },
  });
  const pintar = () => {
    turno = 0;
    efectos = [];
    return ChatWindow({ ...PROPS, ...quien, product, initialMessages: iniciales });
  };
  const primera = pintar();
  const ponerRef = (props: Record<string, unknown> | undefined, nodo: object) => { (props?.ref as { current: unknown }).current = nodo; };
  ponerRef(buscarElementos(primera, "textarea")[0]?.props, caja);
  const conRef = buscarElementos(primera, "div").filter((d) => d.props?.ref);
  ponerRef(conRef.find((d) => d.props?.style)?.props, hueco);
  ponerRef(conRef.find((d) => /overflow-y-auto/.test(String(d.props?.className)))?.props, lista);
  ponerRef(conRef.find((d) => /bottom-0 z-10/.test(String(d.props?.className)))?.props, compositor);
  enPantalla = true;
  for (const correr of alMontar) correr();
  const limpiezas = efectos.map((efecto) => efecto());
  await asentar();
  const campo = () => buscarElementos(pintar(), "textarea")[0]?.props as { value: string; onChange: (e: object) => void; onKeyDown: (e: object) => void };
  const mandar = () => (buscarElementos(pintar(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: nada });
  const globos = () => {
    const arbol = pintar();
    return mensajes.map((m) => {
      const [fila] = buscarPorProp(arbol, "data-message-id", m.id);
      assert.ok(fila, `no se pinta ${m.id}`);
      const boton = buscarElementos(fila.children, "button").find((b) => textoDe(b) === "Reintentar");
      const alGlobo = { currentTarget: { closest: () => ({ focus: () => { if (fila.tabIndex === -1) enfocados.push(m.id); } }) } };
      return {
        id: m.id,
        texto: textoDe(fila.children),
        palomita: buscarElementos(fila.children, Palomita).length > 0,
        reintentar: boton && (() => (boton.props?.onClick as (e: object) => void)(alGlobo)),
      };
    });
  };
  return {
    pintar,
    servidor,
    enfocados,
    avisos: avisos.llamadas,
    globos,
    /** Los globos que no salieron, por el texto con el que empiezan. */
    sinSalir: () => globos().filter((g) => /No se envió|No pudimos confirmar/.test(g.texto)).map((g) => g.texto),
    escribir: (value: string) => campo().onChange({ target: { value } }),
    elegir: (fotos: File[]) => (buscarPorProp(pintar(), "vidrio", true).find((p) => p.onElegir)?.onElegir as (f: File[]) => void)(fotos),
    enviar: mandar,
    /** Enter en la caja. Devuelve si el navegador bajaria de renglon. */
    enter: ({ puntero = "fino", ...tecla }: { puntero?: "fino" | "dedo"; repeat?: boolean; shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) => {
      punteroFino = puntero === "fino";
      const evento = {
        key: "Enter", shiftKey: false, keyCode: 13, ...tecla, nativeEvent: { isComposing: tecla.isComposing ?? false },
        defaultPrevented: false,
        preventDefault: () => { evento.defaultPrevented = true; },
        currentTarget: { form: { querySelector: (cual: string) => (cual === "[type=submit]" ? { click: mandar } : null) } },
      };
      campo().onKeyDown(evento);
      return !evento.defaultPrevented;
    },
    caja,
    lista,
    compositor,
    hueco,
    /** La persona desliza la conversacion hasta ahi. */
    deslizar: (a: number) => {
      const [conversacion] = buscarElementos(pintar(), "div").filter((d) => /overflow-y-auto/.test(String(d.props?.className)));
      lista.scrollTop = a;
      (conversacion?.props?.onScroll as () => void)();
    },
    /** Corre lo que React hace despues de pintar. */
    despuesDePintar: () => { pintar(); for (const efecto of efectos.splice(0)) efecto(); },
    /** Las veces que la conversacion se fue al final. */
    bajadas: () => bajadas,
    ver: () => ({ campo: campo().value, fotos: (buscarPorProp(pintar(), "ocupado", false)[0]?.fotos as File[]).length }),
    aviso: () => buscarElementos(pintar(), "p").filter((p) => String(p.props?.className).includes("--danger")).map((p) => p.props?.children).join(),
    /** Las fotos que se borraron del almacen, y las que se subieron. */
    borradas,
    subidas,
    /** Toca «Reintentar» en el primer globo que no salio (o en el que se diga). */
    reintentar: async (cual = 0) => {
      const boton = globos().flatMap((g) => g.reintentar ?? [])[cual];
      assert.ok(boton, "no hay ningun «Reintentar»");
      boton();
      await asentar();
    },
    /** Supabase Realtime trae un mensaje guardado. */
    llega: async (m: Mensaje) => {
      servidor.mensajes.push(m);
      oyentes.find((o) => o.tabla === "messages" && o.evento === "INSERT")?.cb({ eventType: "INSERT", new: m });
      await asentar();
    },
    /** La conversacion se vuelve a leer entera, como al recuperar la conexion. */
    recuperar: async () => {
      oyentes.find((o) => o.tabla === "chats")?.cb({ eventType: "UPDATE", new: {} });
      await asentar();
    },
    /** Toca la barra de la publicacion. */
    irALaPublicacion: () => (buscarPorProp(pintar(), "href", "/muebles/mesa-de-pino")[0]?.onNavigate as () => void)(),
    salir: () => {
      pintar();
      const deLosDeEntrada = [...deEntrada].map((n) => (memoria[n] as { limpiar: unknown }).limpiar);
      for (const limpiar of [...deLosDeEntrada, ...limpiezas]) if (typeof limpiar === "function") limpiar();
    },
  };
}

const TEXTO = "Hola, ¿todavía lo tienes? Paso por él hoy.";
const OTRO = "¿Aceptas transferencia?";
/** Se corto o no hubo respuesta: pudo salir, y el globo no dice que no. */
const NO_SALIO = `${TEXTO}No pudimos confirmar si se envióReintentar`;
const FOTO = new File(["x"], "foto.jpg");
const ADJUNTO = { path: "foto.jpg", tipo: "image" };
const rechazado: Enviar = async () => ({ error: "Demasiados mensajes" });
const sinRed: Enviar = async () => {
  throw new TypeError("Failed to fetch");
};

/** Un mensaje ya guardado: propio y de hace un momento, si no se dice otra cosa. */
const guardado = (id: string, texto: string, mas: Partial<Mensaje> = {}): Mensaje => ({
  id, chat_id: "c1", autor_id: "u1", texto, attachments: [], created_at: "2026-12-22T10:05:00.123456+00:00",
  leido_por_comprador: true, leido_por_vendedor: false, ...mas,
});
const SALUDO = guardado("m0", "Buenas", { autor_id: "u2", created_at: "2026-12-22T10:00:00+00:00" });

/** Envios que contestan cuando la prueba quiere y en el orden que quiera. */
function aMano() {
  const envios: Array<{ texto: string; adjuntos: unknown; sale: (id: string) => Promise<void>; rechaza: () => Promise<void>; seCorta: () => Promise<void> }> = [];
  const enviar: Enviar = (_chat, texto, adjuntos) => new Promise((si, no) => {
    envios.push({
      texto,
      adjuntos,
      sale: (id) => { si({ data: { id } }); return asentar(); },
      rechaza: () => { si({ error: "Demasiados mensajes" }); return asentar(); },
      seCorta: () => { no(new TypeError("Failed to fetch")); return asentar(); },
    });
  });
  return { enviar, envios };
}

/** El chat con uno o mas mensajes mandados y todavia sin respuesta. */
async function enCamino(textos: string[], iniciales = [SALUDO], fotos: File[] = []) {
  const { enviar, envios } = aMano();
  const chat = await abrirChat(enviar, iniciales);
  for (const texto of textos) {
    if (fotos.length > 0) chat.elegir(fotos);
    chat.escribir(texto);
    chat.enviar();
    await asentar();
  }
  assert.equal(envios.length, textos.length);
  return { chat, envios, uno: envios[0]!, dos: envios[1]! };
}

const pararReloj = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout"] });

test("mientras no sale dice «Enviando…» y no lleva palomita; al salir, si", async () => {
  const { chat, uno } = await enCamino([TEXTO]);
  const [, enviando] = chat.globos();
  assert.equal(enviando?.texto, `${TEXTO}Enviando…`);
  assert.equal(enviando?.palomita, false);
  await uno.sale("m1");
  const [, salio] = chat.globos();
  assert.equal(salio?.id, "m1");
  assert.equal(salio?.palomita, true);
  assert.doesNotMatch(salio?.texto ?? "", /Enviando|No se envió/);
  assert.deepEqual(chat.ver(), { campo: "", fotos: 0 });
});

for (const [caso, fallar, visto] of [
  ["el servidor lo rechaza y dice por que", rechazado, `${TEXTO}Demasiados mensajesNo se envióReintentar`],
  ["se corta la red", sinRed, NO_SALIO],
] as const) {
  test(`si no sale, el globo se queda en su sitio con «Reintentar» y no toca lo que se escribe: ${caso}`, async () => {
    const chat = await abrirChat(fallar, [SALUDO]);
    chat.escribir(TEXTO);
    chat.enviar();
    chat.escribir(OTRO);
    await asentar();
    const [, globo] = chat.globos();
    assert.equal(globo?.texto, visto);
    assert.equal(globo?.palomita, false);
    assert.equal(chat.ver().campo, OTRO);
    assert.equal(chat.aviso(), "", "el fallo se dice en el globo");
  });
}

test("con otra cuenta, un corte tampoco dice que no se envio", async () => {
  const chat = await abrirChat(sinMotivo, [SALUDO]);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.deepEqual(chat.sinSalir(), [NO_SALIO]);
});

test("a los 20 segundos sin respuesta deja de decir «Enviando…»; si al final sale, el globo se corrige solo", async (t) => {
  pararReloj(t);
  const { chat, uno } = await enCamino([TEXTO]);
  t.mock.timers.tick(19_999);
  await asentar();
  assert.deepEqual(chat.sinSalir(), []);
  t.mock.timers.tick(1);
  await asentar();
  assert.deepEqual(chat.sinSalir(), [NO_SALIO]);
  await uno.sale("m1");
  assert.deepEqual(chat.globos().map((g) => [g.id, g.palomita]), [["m0", false], ["m1", true]]);
});

test("Reintentar manda lo mismo una sola vez, aunque se toque dos, y el globo no cambia de sitio", async () => {
  const { chat, envios, uno, dos } = await enCamino([TEXTO, OTRO]);
  await uno.rechaza();
  await dos.sale("m2");
  const [, globo] = chat.globos();
  globo?.reintentar?.();
  globo?.reintentar?.();
  await asentar();
  assert.deepEqual(envios.map((e) => e.texto), [TEXTO, OTRO, TEXTO]);
  assert.equal(chat.globos()[1]?.texto, `${TEXTO}Enviando…`);
  await envios[2]!.sale("m3");
  assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m3", "m2"]);
});

test("con el teclado no se pierde el lugar: al reintentar, el foco pasa al globo", async () => {
  const chat = await abrirChat(rechazado, [SALUDO]);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  const globo = chat.globos()[1]?.id;
  await chat.reintentar();
  assert.deepEqual(chat.enfocados, [globo]);
});

test("si se corto pero si habia salido, Reintentar lo encuentra guardado y no lo manda otra vez", async () => {
  const { chat, envios, uno } = await enCamino([TEXTO]);
  await uno.seCorta();
  chat.servidor.mensajes.push(guardado("m1", TEXTO));
  await chat.reintentar();
  assert.equal(envios.length, 1);
  assert.deepEqual(chat.globos().map((g) => [g.id, g.palomita]), [["m0", false], ["m1", true]]);
});

test("tambien lo encuentra si el servidor le quito algo parecido a una etiqueta", async () => {
  const { chat, envios, uno } = await enCamino(["Mándalo a <ana@example.invalid> hoy"]);
  await uno.seCorta();
  chat.servidor.mensajes.push(guardado("m1", "Mándalo a  hoy"));
  await chat.reintentar();
  assert.equal(envios.length, 1);
  assert.deepEqual(chat.sinSalir(), []);
});

test("si no se puede comprobar, no se manda: el globo sigue ahi para otro intento", async () => {
  const { chat, envios, uno } = await enCamino([TEXTO]);
  await uno.seCorta();
  chat.servidor.falla = true;
  await chat.reintentar();
  assert.equal(envios.length, 1);
  assert.deepEqual(chat.sinSalir(), [NO_SALIO]);
  chat.servidor.falla = false;
  await chat.reintentar();
  assert.equal(envios.length, 2);
});

const NO_LO_PRUEBAN: ReadonlyArray<readonly [string, Mensaje[], Mensaje[]]> = [
  ["uno propio que ya se veia", [SALUDO, guardado("m1", TEXTO)], []],
  ["uno propio de otro dia", [SALUDO], [guardado("m1", TEXTO, { created_at: "2026-12-20T10:00:00+00:00" })]],
  ["uno igual de la otra persona", [SALUDO], [guardado("m1", TEXTO, { autor_id: "u2" })]],
];
for (const [caso, iniciales, nuevos] of NO_LO_PRUEBAN) {
  test(`un mensaje igual que no es el que se mando no impide reintentar: ${caso}`, async () => {
    const { chat, envios, uno } = await enCamino([TEXTO], iniciales);
    await uno.seCorta();
    for (const m of nuevos) await chat.llega(m);
    assert.deepEqual(chat.sinSalir(), [NO_SALIO]);
    await chat.reintentar();
    assert.equal(envios.length, 2);
  });
}

for (const alFinal of ["sale", "no sale"] as const) {
  test(`vencido el tope, Reintentar espera al envio que sigue en camino antes de decidir: al final ${alFinal}`, async (t) => {
    pararReloj(t);
    const { chat, envios, uno } = await enCamino([TEXTO]);
    t.mock.timers.tick(20_000);
    await asentar();
    await chat.reintentar();
    assert.equal(envios.length, 1, "el primero todavia puede salir");
    assert.equal(chat.globos()[1]?.texto, `${TEXTO}Enviando…`);
    if (alFinal === "sale") {
      await uno.sale("m1");
      assert.equal(envios.length, 1);
      assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m1"]);
    } else {
      await uno.seCorta();
      assert.equal(envios.length, 2);
      await envios[1]!.sale("m2");
      assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m2"]);
    }
  });
}

test("si el tope vence mientras Reintentar espera, no manda nada despues", async (t) => {
  pararReloj(t);
  const { chat, envios, uno } = await enCamino([TEXTO]);
  t.mock.timers.tick(20_000);
  await asentar();
  await chat.reintentar();
  t.mock.timers.tick(20_000);
  await asentar();
  assert.deepEqual(chat.sinSalir(), [NO_SALIO]);
  await uno.seCorta();
  assert.equal(envios.length, 1, "la persona ya leyo que no se pudo confirmar");
});

for (const via of ["llega", "recuperar"] as const) {
  test(`si se ve que si salio, el globo que fallo se quita y no queda doble: ${via === "llega" ? "por el tiempo real" : "al releer la conversacion"}`, async () => {
    const { chat, uno } = await enCamino([TEXTO]);
    await uno.seCorta();
    if (via === "llega") await chat.llega(guardado("m1", TEXTO));
    else {
      chat.servidor.mensajes.push(guardado("m1", TEXTO));
      await chat.recuperar();
    }
    assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m1"]);
  });
}

test("de dos iguales que fallaron, el que aparece guardado solo quita uno", async () => {
  const { chat, envios, uno, dos } = await enCamino(["Hola", "Hola"]);
  await uno.seCorta();
  await dos.seCorta();
  await chat.llega(guardado("m1", "Hola"));
  assert.equal(chat.sinSalir().length, 1);
  await chat.recuperar();
  assert.equal(chat.sinSalir().length, 1, "releer el mismo no quita el otro");
  await chat.reintentar();
  assert.equal(envios.length, 3);
});

const LAS_CLAVES = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** El chat con `textos` mandados y cortados, y la clave que llevo cada envio. */
async function cortadosConClave(textos: string[]) {
  const claves: string[] = [];
  const enviar = async (...datos: unknown[]) => {
    claves.push(String(datos[5]));
    throw new TypeError("Failed to fetch");
  };
  const chat = await abrirChat(enviar, [SALUDO]);
  for (const texto of textos) {
    chat.escribir(texto);
    chat.enviar();
    await asentar();
  }
  return { chat, claves };
}

test("cada mensaje lleva su clave, y «Reintentar» manda la misma", async () => {
  const { chat, claves } = await cortadosConClave([TEXTO, OTRO]);
  await chat.reintentar();
  await chat.reintentar();
  assert.equal(claves.length, 4);
  for (const clave of claves) assert.match(clave, LAS_CLAVES);
  assert.notEqual(claves[0], claves[1]);
  assert.deepEqual(claves.slice(2), [claves[0], claves[0]]);
});

for (const via of ["llega", "reintentar"] as const) {
  test(`de dos iguales, el que quedo guardado se reconoce por su clave y el otro se queda: ${via}`, async () => {
    const { chat, claves } = await cortadosConClave(["Hola", "Hola"]);
    const [, primero, segundo] = chat.globos();
    const elSegundo = guardado("m1", "Hola", { clave_idempotencia: claves[1] });
    if (via === "llega") await chat.llega(elSegundo);
    else {
      chat.servidor.mensajes.push(elSegundo);
      await chat.reintentar();
      assert.equal(claves[2], claves[0], "el primero no salio: se manda");
      await chat.reintentar(1);
      assert.equal(claves.length, 3, "el segundo ya estaba");
    }
    const ids = chat.globos().map((g) => g.id);
    assert.ok(ids.includes(primero!.id) && ids.includes("m1") && !ids.includes(segundo!.id), ids.join());
  });
}

test("si la clave dice que es el mismo, lo es aunque el servidor guarde el texto de otro modo", async () => {
  const { chat, claves } = await cortadosConClave([TEXTO]);
  await chat.llega(guardado("m1", "Hola, todavia lo tienes", { clave_idempotencia: claves[0] }));
  assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m1"]);
});

test("dos iguales reintentados a la vez: el guardado es de uno y el otro se manda", async () => {
  const { chat, envios, uno, dos } = await enCamino(["Hola", "Hola"]);
  await uno.seCorta();
  await dos.seCorta();
  chat.servidor.mensajes.push(guardado("m1", "Hola"));
  const [, primero, segundo] = chat.globos();
  primero?.reintentar?.();
  segundo?.reintentar?.();
  await asentar();
  assert.equal(envios.length, 3);
  await envios[2]!.sale("m2");
  assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m1", "m2"]);
});

test("Reintentar no toma por suyo otro mensaje igual que todavia esta saliendo", async () => {
  const { chat, envios, uno, dos } = await enCamino(["Hola", "Hola"]);
  await uno.rechaza();
  chat.servidor.mensajes.push(guardado("m2", "Hola"));
  await chat.reintentar();
  assert.equal(envios.length, 2, "primero se sabe de quien es el guardado");
  await dos.sale("m2");
  assert.equal(envios.length, 3);
});

test("un mensaje con foto que no salio se reintenta con la foto ya subida", async () => {
  const { chat, envios, uno } = await enCamino([TEXTO], [SALUDO], [FOTO]);
  await uno.rechaza();
  assert.deepEqual(chat.ver(), { campo: "", fotos: 0 });
  assert.deepEqual(chat.borradas, [], "Reintentar la va a necesitar");
  await chat.reintentar();
  assert.deepEqual(chat.subidas, ["foto.jpg"], "no se sube dos veces");
  assert.deepEqual(envios[1]?.adjuntos, [ADJUNTO]);
});

test("un mensaje con otra foto no prueba que este saliera; con la suya, si", async () => {
  const { chat, uno } = await enCamino([""], [SALUDO], [FOTO]);
  await uno.seCorta();
  await chat.llega(guardado("m1", "", { attachments: [{ path: "otra.jpg", tipo: "image" }] }));
  assert.equal(chat.sinSalir().length, 1);
  await chat.llega(guardado("m2", "", { attachments: [ADJUNTO] }));
  assert.equal(chat.sinSalir().length, 0);
});

const noSube = async () => {
  throw new Error("no se pudo subir una de ellas.");
};

test("si la foto no llega a subir, vuelve con su texto y no pisa lo que se escribia", async () => {
  const chat = await abrirChat(rechazado, [SALUDO], noSube);
  chat.elegir([FOTO]);
  chat.escribir(TEXTO);
  chat.enviar();
  chat.escribir(OTRO);
  await asentar();
  assert.deepEqual(chat.ver(), { campo: `${TEXTO} ${OTRO}`, fotos: 1 });
  assert.match(chat.aviso(), /no se pudo subir una de ellas/);
  assert.equal(chat.globos().length, 1, "sin globo: no se llego a mandar");
});

// Con otra cuenta, un corte llega como el aviso generico (sin-texto-del-fallo.ts).
const sinMotivo: Enviar = async () => ({ error: "No se pudo enviar el mensaje" });
for (const [caso, fallar, aviso, borradas] of [
  ["el servidor dijo que no", rechazado, "No se envió tu mensaje a Ana.", ["foto.jpg"]],
  ["se corto", sinRed, "No sabemos si le llegó tu mensaje a Ana. Míralo en el chat.", []],
  ["se corto con otra cuenta", sinMotivo, "No sabemos si le llegó tu mensaje a Ana. Míralo en el chat.", []],
] as const) {
  test(`al salir con un mensaje sin enviar se dice a quien; la foto solo se borra si es seguro que no salio: ${caso}`, async () => {
    const chat = await abrirChat(fallar, [SALUDO]);
    chat.elegir([FOTO]);
    chat.escribir(TEXTO);
    chat.enviar();
    await asentar();
    assert.equal(chat.avisos.length, 0, "dentro del chat ya lo dice el globo");
    assert.deepEqual(chat.borradas, []);
    chat.salir();
    assert.deepEqual(chat.avisos.map(([texto]) => texto), [aviso]);
    assert.deepEqual(chat.borradas, borradas);
  });
}

test("si falla despues de salir del chat, tambien se dice", async () => {
  const { chat, uno } = await enCamino([TEXTO]);
  chat.salir();
  assert.equal(chat.avisos.length, 0, "todavia puede salir");
  await uno.rechaza();
  assert.deepEqual(chat.avisos.map(([texto]) => texto), ["No se envió tu mensaje a Ana."]);
});

test("si la foto no sube y la persona ya salio del chat, tambien se dice", async () => {
  const chat = await abrirChat(rechazado, [SALUDO], noSube);
  chat.elegir([FOTO]);
  chat.enviar();
  chat.salir();
  await asentar();
  assert.deepEqual(chat.avisos.map(([texto]) => texto), ["No se envió tu mensaje a Ana."]);
});

test("al salir sin nada pendiente no se dice nada", async () => {
  const { chat, uno, envios } = await enCamino([TEXTO]);
  await uno.rechaza();
  await chat.reintentar();
  await envios[1]!.sale("m1");
  chat.salir();
  assert.equal(chat.avisos.length, 0);
});

const MESA = {
  id: "p1", titulo: "Mesa de pino", precio: 900, modo_precio: "precio", precio_negociable: false, imagen_principal: null,
  creador_id: "u2", estatus: "disponible", is_hidden: false, slug: "mesa-de-pino", categoria: "muebles",
} as NonNullable<Props["product"]>;
const LISTA = "Mesa $900\nSilla $300\n\nBanco $250";
test("una lista pegada se manda y se ve con sus saltos de renglon", async () => {
  const { chat, envios } = await enCamino([LISTA]);
  assert.equal(envios[0]?.texto, LISTA);
  const [parrafo] = buscarElementos(chat.pintar(), "p").filter((p) => p.props?.children === LISTA);
  assert.match(String(parrafo?.props?.className), /\bwhitespace-pre-wrap\b/);
});

test("en el encabezado va la foto del producto o, si no tiene, su inicial", async () => {
  const laFoto = async (imagen_principal: string | null) => {
    const chat = await abrirChat(rechazado, [SALUDO], undefined, { ...MESA, imagen_principal });
    const [foto] = buscarElementos(chat.pintar(), FotoDelProducto);
    return { src: foto?.props?.src, inicial: textoDe(foto?.props?.children) };
  };
  assert.deepEqual(await laFoto("https://fotos.test/mesa.jpg"), { src: "https://fotos.test/mesa.jpg", inicial: "M" });
  assert.deepEqual(await laFoto(null), { src: null, inicial: "M" });
});

test("junto al precio del producto va por que se cobra; sin precio no hay nada que preguntar", async () => {
  const conPorQue = async (product: typeof MESA) => {
    const chat = await abrirChat(rechazado, [SALUDO], undefined, product);
    return buscarElementos(chat.pintar(), "p").filter((p) => buscarPorProp(p, "productoId", "p1").some(({ supabase }) => supabase)).map((p) => textoDe(p));
  };
  assert.deepEqual(await conPorQue(MESA), ["$900 MXN"]);
  assert.deepEqual(await conPorQue({ ...MESA, precio: null, modo_precio: "cotizacion" }), []);
});

test("la caja mide lo que su texto, y vuelve a un renglon al mandarlo", async () => {
  const chat = await abrirChat(async () => ({ data: { id: "m9" } }), [SALUDO]);
  chat.caja.scrollHeight = 99;
  chat.escribir(LISTA);
  chat.pintar();
  assert.equal(chat.caja.style.height, "99px");
  chat.caja.scrollHeight = 36;
  chat.enviar();
  chat.pintar();
  assert.equal(chat.caja.style.height, "36px");
});

for (const [caso, tecla, manda] of [
  ["en computadora, Enter manda", {}, true],
  ["en computadora, Mayus+Enter baja de renglon", { shiftKey: true }, false],
  ["en el telefono, Enter baja de renglon", { puntero: "dedo" }, false],
  ["mientras se compone texto, Enter solo lo acepta", { isComposing: true }, false],
  ["en Safari, el Enter que cierra la composicion tampoco manda", { keyCode: 229 }, false],
] as const) {
  test(caso, async () => {
    const { enviar, envios } = aMano();
    const chat = await abrirChat(enviar, [SALUDO]);
    chat.escribir(TEXTO);
    assert.equal(chat.enter(tecla), !manda);
    await asentar();
    assert.deepEqual(envios.map((e) => e.texto), manda ? [TEXTO] : []);
    assert.equal(chat.ver().campo, manda ? "" : TEXTO);
  });
}

type Vista = typeof import("./view-state");
/** Una memoria de verdad, compartida por todos los chats que se abran con ella. */
async function conMemoria() {
  const vista = await cargarReal<Vista>("lib/chat/view-state.ts", { globales: { window: {} } });
  return { vista, abrir: (iniciales = [SALUDO]) => abrirChat(async () => ({ data: { id: "m9" } }), iniciales, undefined, MESA, vista) };
}

test("lo escrito a medias vuelve al volver al chat, y se ven los mensajes nuevos", async () => {
  const { abrir } = await conMemoria();
  const antes = await abrir();
  antes.escribir(LISTA);
  antes.salir();
  const alVolver = await abrir([SALUDO, guardado("m1", "¿Sigues ahí?", { autor_id: "u2" })]);
  assert.equal(alVolver.ver().campo, LISTA);
  assert.equal(alVolver.bajadas(), 1, "se va al final, como al abrir cualquier chat");
  alVolver.salir();
  assert.equal((await abrir()).ver().campo, LISTA, "sin mandarlo, sigue ahi");
});

test("lo que ya se mando no vuelve a la caja, tampoco si se mando camino a la publicacion", async () => {
  const { abrir } = await conMemoria();
  for (const deCamino of [false, true]) {
    const chat = await abrir();
    chat.escribir(TEXTO);
    if (deCamino) chat.irALaPublicacion();
    chat.enviar();
    await asentar();
    chat.salir();
    assert.equal((await abrir()).ver().campo, "");
  }
});

test("al volver de la publicacion se queda donde estaba, con lo ultimo que se escribio", async () => {
  const { abrir } = await conMemoria();
  const antes = await abrir();
  antes.escribir(TEXTO);
  antes.irALaPublicacion();
  antes.escribir(OTRO);
  antes.salir();
  const alVolver = await abrir();
  assert.equal(alVolver.ver().campo, OTRO);
  assert.equal(alVolver.bajadas(), 0);
});

test("lo que se borro de la caja camino a la publicacion no reaparece", async () => {
  const { abrir } = await conMemoria();
  const antes = await abrir();
  antes.escribir(TEXTO);
  antes.irALaPublicacion();
  antes.escribir("");
  antes.salir();
  assert.equal((await abrir()).ver().campo, "");
});

test("si el mismo chat se rehace de golpe, como al cambiar de cuenta, lo escrito sigue en la caja", async () => {
  const { vista, abrir } = await conMemoria();
  vista.saveChatDraft("u1", "c1", TEXTO);
  // React pinta el chat nuevo antes de limpiar el anterior: en ese momento aun no hay nada guardado.
  let pintando = true;
  const rehecho = await abrirChat(async () => ({ data: { id: "m9" } }), [SALUDO], undefined, MESA, {
    ...vista,
    readChatViewState: (cuenta: string, chat: string) => {
      if (!pintando) return vista.readChatViewState(cuenta, chat);
      pintando = false;
      return undefined;
    },
  });
  assert.equal(rehecho.ver().campo, TEXTO);
  rehecho.salir();
  assert.equal((await abrir()).ver().campo, TEXTO, "y tampoco se pierde despues");
});

/**
 * Una pestaña: lo que guarda sigue ahi aunque la pagina se recargue, que es volver a cargar todos los modulos.
 * Nadie llama a `salir`: al recargarse, la pantalla se va sin avisar.
 */
function pestana() {
  const sessionStorage = crearAlmacenFalso();
  return {
    sessionStorage,
    async cargarPagina() {
      const globales = { window: { sessionStorage } };
      const vista = await cargarReal<Vista>("lib/chat/view-state.ts", { globales });
      const guardado = await cargarReal<typeof import("./borrador-guardado")>("lib/chat/borrador-guardado.ts", { globales });
      return {
        vista,
        abrir: (enviar: Enviar = async () => ({ data: { id: "m9" } }), iniciales = [SALUDO], quien: Partial<Props> = {}, subir?: () => Promise<void>, tecleado?: string) =>
          abrirChat(enviar, iniciales, subir, MESA, vista, [], quien, guardado, tecleado),
      };
    },
  };
}

test("si la pagina se recarga, lo que se estaba escribiendo vuelve a la caja; en otro chat o con otra cuenta, no", async () => {
  const { cargarPagina } = pestana();
  const antes = await (await cargarPagina()).abrir();
  antes.escribir(LISTA);
  antes.pintar();
  const pagina = await cargarPagina();
  assert.equal((await pagina.abrir()).ver().campo, LISTA);
  assert.equal((await pagina.abrir(undefined, [SALUDO], { chatId: "c2" })).ver().campo, "");
  assert.equal((await pagina.abrir(undefined, [SALUDO], { currentUserId: "u3" })).ver().campo, "");
});

for (const [caso, antes, tecleado, queda] of [
  ["sin nada guardado, se queda", "", OTRO, OTRO],
  ["con algo guardado, va despues", TEXTO, OTRO, `${TEXTO}\n${OTRO}`],
  ["si es lo mismo, porque lo repuso el navegador al recargar, sale una vez", TEXTO, TEXTO, TEXTO],
  ["si se siguio escribiendo sobre lo que repuso el navegador, tampoco se repite", TEXTO, `${TEXTO} y luego`, `${TEXTO} y luego`],
  ["si solo se parece al final de lo guardado, no se pierde", TEXTO, TEXTO.slice(-4), `${TEXTO}\n${TEXTO.slice(-4)}`],
] as const) {
  test(`lo que ya estaba en la caja cuando la pagina empezo a responder no se pierde: ${caso}`, async () => {
    const { cargarPagina } = pestana();
    const primero = await (await cargarPagina()).abrir();
    primero.escribir(antes);
    primero.pintar();
    const chat = await (await cargarPagina()).abrir(undefined, undefined, undefined, undefined, tecleado);
    assert.equal(chat.ver().campo, queda);
    chat.enviar();
    await asentar();
    assert.equal(chat.globos().at(-1)?.id, "m9", "y se puede mandar");
  });
}

test("la sesion se vence al enviar y la pagina se va a entrar: al volver, el mensaje esta en la caja, antes de lo que se seguia escribiendo", async () => {
  const { cargarPagina } = pestana();
  const antes = await (await cargarPagina()).abrir(() => new Promise(() => {}));
  antes.escribir(TEXTO);
  antes.enviar();
  antes.escribir(OTRO);
  antes.pintar();
  await asentar();
  const { abrir } = await cargarPagina();
  assert.equal((await abrir()).ver().campo, `${TEXTO}\n${OTRO}`);
  assert.equal((await abrir()).ver().campo, `${TEXTO}\n${OTRO}`, "una sola vez cada uno");
});

test("si no se supo pero si salio, al volver no esta en la caja: ya se ve en el chat", async () => {
  const { cargarPagina, sessionStorage } = pestana();
  const antes = await (await cargarPagina()).abrir(() => new Promise(() => {}));
  antes.escribir(TEXTO);
  antes.enviar();
  antes.pintar();
  await asentar();
  const { abrir } = await cargarPagina();
  assert.equal((await abrir(undefined, [SALUDO, guardado("m1", TEXTO)])).ver().campo, "");
  assert.equal(sessionStorage.length, 0);
});

test("lo que se envio bien, o se borro de la caja, no deja nada guardado", async () => {
  const { cargarPagina, sessionStorage } = pestana();
  const chat = await (await cargarPagina()).abrir();
  chat.escribir(TEXTO);
  chat.pintar();
  assert.equal(sessionStorage.length, 1);
  chat.enviar();
  chat.pintar();
  await asentar();
  assert.equal(sessionStorage.length, 0);
  chat.escribir(OTRO);
  chat.pintar();
  chat.escribir("");
  chat.pintar();
  assert.equal(sessionStorage.length, 0);
});

test("un mensaje rechazado que se quedo en el chat vuelve a la caja la proxima vez; uno que sigue en camino, no", async () => {
  const pagina = await pestana().cargarPagina();
  const rechazo = await pagina.abrir(rechazado);
  rechazo.escribir(TEXTO);
  rechazo.enviar();
  await asentar();
  rechazo.salir();
  assert.equal((await pagina.abrir()).ver().campo, TEXTO);

  const otra = await pestana().cargarPagina();
  const lento = await otra.abrir(() => new Promise(() => {}));
  lento.escribir(TEXTO);
  lento.enviar();
  await asentar();
  lento.salir();
  assert.equal((await otra.abrir()).ver().campo, "");
});

test("si el globo que fallo se quito porque si habia salido, no vuelve a la caja aunque despues ya no se vea entre los ultimos", async () => {
  const pagina = await pestana().cargarPagina();
  const chat = await pagina.abrir(sinRed);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.equal(chat.sinSalir().length, 1);
  await chat.llega(guardado("m1", TEXTO));
  assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m1"]);
  chat.salir();
  assert.equal((await pagina.abrir()).ver().campo, "");
});

test("si la pagina se recarga mientras suben las fotos, el texto no se pierde", async () => {
  const { cargarPagina } = pestana();
  const antes = await (await cargarPagina()).abrir(undefined, [SALUDO], {}, () => new Promise(() => {}));
  antes.elegir([FOTO]);
  antes.escribir(TEXTO);
  antes.enviar();
  antes.pintar();
  await asentar();
  assert.equal((await (await cargarPagina()).abrir()).ver().campo, TEXTO);
});

test("al cerrar la sesion, lo guardado de esa cuenta se borra de la pestaña", async () => {
  const { cargarPagina, sessionStorage } = pestana();
  const { vista, abrir } = await cargarPagina();
  const chat = await abrir();
  chat.escribir(TEXTO);
  chat.pintar();
  vista.olvidarChatsDeCuenta("u1");
  chat.salir();
  assert.equal(sessionStorage.length, 0);
});

test("si la cuenta sale mientras suben sus fotos, el mensaje no se vuelve a guardar", async () => {
  const { cargarPagina, sessionStorage } = pestana();
  const { vista, abrir } = await cargarPagina();
  let subidas = () => {};
  const chat = await abrir(rechazado, [SALUDO], {}, () => new Promise<void>((listo) => { subidas = listo; }));
  chat.elegir([FOTO]);
  chat.escribir(TEXTO);
  chat.enviar();
  chat.pintar();
  await asentar();
  assert.equal(sessionStorage.length, 1);
  vista.olvidarChatsDeCuenta("u1");
  chat.salir();
  subidas();
  await asentar();
  assert.equal(sessionStorage.length, 0);
});

test("sin almacenamiento el chat se abre, se escribe y se envia igual", async () => {
  const { cargarPagina, sessionStorage } = pestana();
  sessionStorage.lanzar = true;
  const chat = await (await cargarPagina()).abrir();
  chat.escribir(TEXTO);
  assert.equal(chat.ver().campo, TEXTO);
  chat.enviar();
  await asentar();
  assert.deepEqual(chat.globos().map((g) => g.id), ["m0", "m9"]);
});

test("quien estaba leyendo arriba y manda un mensaje baja a verlo", async () => {
  const chat = await abrirChat(async () => ({ data: { id: "m9" } }), [SALUDO]);
  chat.deslizar(500);
  chat.deslizar(100);
  const antes = chat.bajadas();
  chat.escribir(TEXTO);
  chat.enviar();
  chat.despuesDePintar();
  assert.equal(chat.bajadas(), antes + 1);
});

for (const [caso, desde, queda] of [
  ["estando en lo ultimo, la conversacion sube con ella", 500, 1000],
  ["leyendo mas arriba, la conversacion no se mueve", 100, 100],
] as const) {
  test(`al crecer la caja, ${caso}`, async () => {
    const chat = await abrirChat(async () => ({ data: { id: "m9" } }), [SALUDO]);
    chat.lista.scrollTop = desde;
    chat.compositor.alto = 120;
    chat.escribir(LISTA);
    chat.pintar();
    assert.deepEqual([chat.hueco.style.height, chat.lista.style.scrollPaddingBottom, chat.lista.scrollTop], ["120px", "120px", queda]);
  });
}

test("si la cuenta sale del telefono con el chat abierto, lo escrito no se guarda", async () => {
  const { abrir, vista } = await conMemoria();
  const chat = await abrir();
  chat.escribir(TEXTO);
  vista.olvidarChatsDeCuenta("u1");
  chat.salir();
  assert.equal((await abrir()).ver().campo, "");
});

test("lo escrito antes de ir a la publicacion vuelve una sola vez: ya mandado, no sale otra vez en la caja", async () => {
  const { abrir } = await conMemoria();
  const antes = await abrir();
  antes.escribir(TEXTO);
  antes.irALaPublicacion();
  antes.salir();
  const alVolver = await abrir();
  assert.equal(alVolver.ver().campo, TEXTO);
  alVolver.enviar();
  await asentar();
  alVolver.salir();
  assert.equal((await abrir()).ver().campo, "");
});

test("un chat abierto con un texto listo lo trae en la caja, y nada sale solo", async () => {
  const vista = await cargarReal<typeof import("./view-state")>("lib/chat/view-state.ts", { globales: { window: {} } });
  vista.leaveChatDraft("u1", "c1", TEXTO);
  const enviados: string[] = [];
  const chat = await abrirChat(async (_chat, texto) => { enviados.push(texto); return { data: { id: "m9" } }; }, [SALUDO], undefined, null, vista);
  assert.equal(chat.ver().campo, TEXTO);
  assert.deepEqual(enviados, []);
  chat.enviar();
  await asentar();
  assert.deepEqual(enviados, [TEXTO]);
});

for (const [caso, cambio, enlace] of [
  ["a la vista, abre la publicacion", {}, true],
  ["agotada", { estatus: "agotado" }, false],
  ["oculta", { is_hidden: true }, false],
  ["recien elegida, todavia sin su direccion", { slug: undefined, categoria: undefined }, false],
] as const) {
  test(`la publicacion de arriba del chat: ${caso}`, async () => {
    const chat = await abrirChat(rechazado, [SALUDO], undefined, { ...MESA, ...cambio } as typeof MESA);
    const arbol = chat.pintar();
    assert.equal(buscarPorProp(arbol, "href", "/muebles/mesa-de-pino").length, enlace ? 1 : 0);
    assert.equal(buscarPorProp(arbol, "href", "/buscar?q=Mesa%20de%20pino").length, 0);
    assert.match(textoDe(arbol), /Mesa de pino.*900/, "el titulo y el precio se siguen leyendo");
  });
}

const HORARIO = { id: "r1", nombre: "Horario", texto: "Abrimos de 9 a 6." };
/** El chat de alguien con una respuesta rapida guardada, y los textos que se mandan. */
async function conRespuestaRapida() {
  const enviados: string[] = [];
  const chat = await abrirChat(async (_chat, texto) => { enviados.push(texto); return { data: { id: "m9" } }; }, [SALUDO], undefined, null, undefined, [HORARIO]);
  chat.escribir("/hor");
  await asentar();
  return { chat, enviados };
}

test("una respuesta rapida entra en la caja sin enviarse; se envia hasta el siguiente Enter", async () => {
  const { chat, enviados } = await conRespuestaRapida();
  chat.enter();
  assert.equal(chat.ver().campo, HORARIO.texto);
  assert.deepEqual(enviados, []);
  chat.enter();
  await asentar();
  assert.deepEqual(enviados, [HORARIO.texto]);
  assert.equal(chat.ver().campo, "");
});

test("con Enter sostenido la respuesta se queda en la caja: la repeticion de la tecla no la manda", async () => {
  const { chat, enviados } = await conRespuestaRapida();
  chat.enter();
  for (let i = 0; i < 3; i++) assert.equal(chat.enter({ repeat: true }), false, "tampoco baja de renglon");
  await asentar();
  assert.equal(chat.ver().campo, HORARIO.texto);
  assert.deepEqual(enviados, []);
});

for (const [caso, tecla, queda] of [
  ["en el telefono, Enter tambien pone la marcada", { puntero: "dedo" }, HORARIO.texto],
  ["Mayus+Enter baja de renglon, como siempre", { shiftKey: true }, "/hor"],
  ["el Enter que cierra la composicion no la pone", { isComposing: true }, "/hor"],
  ["el de Safari tampoco", { keyCode: 229 }, "/hor"],
] as const) {
  test(`con la lista de «/» abierta, ${caso}`, async () => {
    const { chat, enviados } = await conRespuestaRapida();
    assert.equal(chat.enter(tecla), queda === "/hor");
    await asentar();
    assert.equal(chat.ver().campo, queda);
    assert.deepEqual(enviados, []);
  });
}

test("la cabecera dice si la otra persona tiene la identidad aprobada, y su nivel no cuenta como tal", async () => {
  const cabecera = async (cambios: object) => {
    const chat = await abrirChat(rechazado, [], undefined, null, undefined, [], { otherUser: { ...PROPS.otherUser!, ...cambios } });
    const [enlace] = buscarPorProp(chat.pintar(), "href", "/vendedor/u2");
    assert.ok(enlace, "el encabezado lleva a su perfil");
    // El nombre del enlace tapa lo de dentro: el sello también se dice ahí.
    return { nombre: enlace["aria-label"], sellos: buscarElementos(enlace.children, SelloVerificado).length };
  };
  assert.deepEqual(await cabecera({ is_verified: true }), { nombre: "Ver perfil verificado de Ana", sellos: 1 });
  assert.deepEqual(await cabecera({ is_verified: false, trust_level: "verificado" }), { nombre: "Ver perfil de Ana", sellos: 0 });
});

test("con la otra cuenta cerrada o suspendida, la cabecera no lleva a un perfil que no existe", async () => {
  const chat = await abrirChat(rechazado, [], undefined, null, undefined, [], { otherUser: null });
  const arbol = chat.pintar();
  assert.deepEqual(buscarPorProp(arbol, "href", "/vendedor/"), []);
  assert.equal(buscarElementos(arbol, "textarea").length, 1, "el chat se sigue abriendo");
});

test("la hoja de etiquetas nombra a quien compra como el chat: a una tienda, por su negocio", async (contexto) => {
  conFichas(contexto, "1");
  const tienda = { ...PROPS.otherUser!, es_vendedor: true, seller_type: "business", nombre_negocio: "Pan de Lupe" };
  for (const [otherUser, nombre] of [[tienda, "Pan de Lupe"], [PROPS.otherUser, "Ana"]] as const) {
    const chat = await abrirChat(rechazado, [], undefined, null, undefined, [], { isBuyer: false, otherUser });
    assert.deepEqual(buscarElementos(chat.pintar(), HojaDeFicha).map((hoja) => hoja.props?.nombre), [nombre]);
  }
  const comprando = await abrirChat(rechazado);
  assert.equal(buscarElementos(comprando.pintar(), HojaDeFicha).length, 0, "quien compra no tiene esa hoja");
});

test("con las etiquetas apagadas, quien vende abre su chat sin el boton, sin la hoja y sin pedirlas", async (contexto) => {
  conFichas(contexto, undefined);
  const chat = await abrirChat(rechazado, [], undefined, null, undefined, [], { isBuyer: false, otherUser: PROPS.otherUser });
  assert.equal(buscarElementos(chat.pintar(), HojaDeFicha).length, 0);
  assert.equal(buscarElementos(chat.pintar(), BotonDeFicha).length, 0);
});
