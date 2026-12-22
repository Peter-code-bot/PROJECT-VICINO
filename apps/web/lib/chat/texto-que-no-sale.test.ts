import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";

type Modulo = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type Props = Parameters<Modulo["ChatWindow"]>[0];
type Mensaje = Props["initialMessages"][number];
type Enviar = (chatId: string, texto: string) => Promise<object>;

const nada = () => {};
const PROPS: Props = {
  chatId: "c1",
  currentUserId: "u1",
  isBuyer: true,
  otherUser: null,
  product: null,
  productRevision: 0,
  initialMessages: [],
  initialSaleConfirmations: [],
  deletedAt: null,
};

/**
 * La pantalla del chat con su envio real y memoria entre una vuelta y otra: lo que
 * se guarda al escribir, al enviar o al fallar se ve la siguiente vez que se pinta.
 */
async function abrirChat(enviar: Enviar, iniciales: Mensaje[] = [], subir = async () => {}, rapidas: object[] = []) {
  const borradas: string[] = [];
  const memoria: unknown[] = [];
  let turno = 0;
  const recordar = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? v(previo) : v);
  let mensajes = iniciales;
  const ponerMensajes = (v: unknown) => { mensajes = valorDe(v, mensajes); };
  const { ChatWindow } = await cargarReal<Modulo>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    globales: { requestAnimationFrame: (f: () => void) => f() },
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = recordar(() => valorDe(inicial));
          return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
        },
        useRef: (inicial: unknown) => memoria[recordar(() => ({ current: inicial }))],
        useMemo: (crear: () => unknown) => crear(),
        useCallback: (fn: unknown) => fn,
        useEffect: nada,
        // Corren de verdad: uno guarda los mensajes que se ven para cuando un envio falle.
        useLayoutEffect: (efecto: () => unknown) => void efecto(),
        useTransition: () => [false, (fn: () => unknown) => void fn()],
      },
      "../actions": { sendMessage: enviar, getMessagesBefore: nada },
      "@/hooks/use-infinite-cursor": {
        useInfiniteCursor: () => ({
          items: mensajes,
          appendLive: (m: Mensaje) => ponerMensajes([...mensajes, m]),
          removeItem: (es: (m: Mensaje) => boolean) => ponerMensajes(mensajes.filter((m) => !es(m))),
          setItems: ponerMensajes,
          loadMore: nada,
        }),
      },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: "ready", updateLive: nada, applySnapshot: nada, failed: false }) },
      "@/hooks/use-chat-operations": { useChatOperations: () => ({ operations: [], history: [], nextCursor: null, refresh: nada }) },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ refrescar: nada }) },
      "@/lib/supabase/client": { createClient: () => ({
        storage: { from: () => ({ remove: async (rutas: string[]) => borradas.push(...rutas) }) },
        from: () => ({ select: () => ({ eq: async () => ({ data: rapidas, error: null }) }) }),
      }) },
      "@/lib/chat/attachments": {
        CHAT_BUCKET: "chat",
        leerAdjuntos: (adjuntos: unknown) => adjuntos,
        subirAdjuntos: async (_cliente: unknown, _chat: unknown, _cuenta: unknown, fotos: File[]) => {
          await subir();
          return fotos.map((f) => ({ path: f.name, tipo: "image" }));
        },
      },
      "./photo-tray": { PhotoPickerButton: nada, PhotoTray: nada, admitirFotos: (ya: File[], nuevas: File[]) => ({ fotos: [...ya, ...nuevas], aviso: "" }) },
    },
    aislarEntrada: {
      reales: [
        "@/hooks/use-optimistic-mutation", "@/hooks/use-respuestas-rapidas", "@/lib/chat/respuestas-rapidas",
        "@/lib/chat/sin-texto-del-fallo", "@/lib/chat/texto-devuelto",
        "@/lib/realtime/reconciliar-chat", "@/lib/sin-lanzar", "@/lib/utils",
      ],
    },
  });
  const pintar = () => {
    turno = 0;
    return ChatWindow({ ...PROPS, initialMessages: iniciales });
  };
  const campo = () => buscarElementos(pintar(), "input")[0]?.props as {
    value: string; onChange: (e: object) => void; onKeyDown: (e: object) => void;
  };
  return {
    escribir: (value: string) => campo().onChange({ target: { value } }),
    /** Enter en la caja: si nadie lo para, el formulario se envia, como en el navegador. */
    enter() {
      let parado = false;
      campo().onKeyDown({ key: "Enter", nativeEvent: { isComposing: false }, preventDefault: () => { parado = true; } });
      if (!parado) this.enviar();
    },
    elegir: (fotos: File[]) => (buscarPorProp(pintar(), "vidrio", true).find((p) => p.onElegir)?.onElegir as (f: File[]) => void)(fotos),
    enviar: () => (buscarElementos(pintar(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: nada }),
    ver: () => ({ campo: campo().value, fotos: (buscarPorProp(pintar(), "ocupado", false)[0]?.fotos as File[]).length }),
    aviso: () => buscarElementos(pintar(), "p").filter((p) => String(p.props?.className).includes("--danger")).map((p) => p.props?.children).join(),
    /** Las fotos que se borraron del almacen. */
    borradas,
    /** Lo que trae la recuperacion de la conversacion, o subir a ver los de antes. */
    aparecen: (...nuevos: readonly Mensaje[]) => {
      ponerMensajes([...mensajes, ...nuevos]);
      pintar();
    },
  };
}

const TEXTO = "Hola, ¿todavía lo tienes? Paso por él hoy.";
const OTRO = "¿Aceptas transferencia?";
const AVISO = "No sabemos si tu mensaje salió. Míralo en la conversación antes de mandarlo otra vez.";
const FOTO = new File(["x"], "foto.jpg");
const asentar = () => new Promise((listo) => setTimeout(listo, 5));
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
  const envios: Array<{ sale: (id: string) => void; rechaza: () => void; seCorta: () => void }> = [];
  const enviar: Enviar = () => new Promise((si, no) => {
    envios.push({
      sale: (id) => si({ data: { id } }),
      rechaza: () => si({ error: "Demasiados mensajes" }),
      seCorta: () => no(new TypeError("Failed to fetch")),
    });
  });
  return { enviar, envios };
}

for (const [caso, fallar] of [["el servidor lo rechaza", rechazado], ["se corta la red", sinRed]] as const) {
  test(`si un mensaje de solo texto no sale, vuelve al campo: ${caso}`, async () => {
    const chat = await abrirChat(fallar);
    chat.escribir(TEXTO);
    chat.enviar();
    assert.equal(chat.ver().campo, "", "el campo se vacia al enviar");
    await asentar();
    assert.deepEqual(chat.ver(), { campo: TEXTO, fotos: 0 });
  });
}

test("si el mensaje no sale y ya se estaba escribiendo otro, no se pierde ninguno", async () => {
  const chat = await abrirChat(rechazado);
  chat.escribir(TEXTO);
  chat.enviar();
  chat.escribir(OTRO);
  await asentar();
  assert.equal(chat.ver().campo, `${TEXTO} ${OTRO}`);
});

test("si no sale un mensaje con foto, vuelven la foto y el texto", async () => {
  const chat = await abrirChat(rechazado);
  chat.elegir([FOTO]);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.deepEqual(chat.ver(), { campo: TEXTO, fotos: 1 });
});

test("si no sale una foto sola, lo que ya se estaba escribiendo se queda", async () => {
  const chat = await abrirChat(rechazado);
  chat.elegir([FOTO]);
  chat.enviar();
  chat.escribir(TEXTO);
  await asentar();
  assert.deepEqual(chat.ver(), { campo: TEXTO, fotos: 1 });
});

test("si el mensaje sale, el campo queda vacio", async () => {
  const chat = await abrirChat(async () => ({ data: { id: "m1" } }));
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.deepEqual(chat.ver(), { campo: "", fotos: 0 });
});

test("si se corta, el aviso manda a mirar la conversacion y no a recargar; un rechazo dice su motivo", async () => {
  for (const [fallar, aviso] of [[sinRed, AVISO], [rechazado, "Demasiados mensajes"]] as const) {
    const chat = await abrirChat(fallar);
    chat.escribir(TEXTO);
    chat.enviar();
    await asentar();
    assert.equal(chat.aviso(), aviso);
  }
});

test("si el mensaje si salio, al verlo en la conversacion se vacia la caja y se quita el aviso", async () => {
  const chat = await abrirChat(sinRed, [SALUDO]);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.equal(chat.ver().campo, TEXTO, "mientras no se ve, el texto sigue en la caja");
  chat.aparecen(guardado("m1", TEXTO));
  assert.deepEqual(chat.ver(), { campo: "", fotos: 0 });
  assert.equal(chat.aviso(), "");
});

for (const texto of [TEXTO, ""]) {
  test(`si el mensaje con foto si salio, se van la foto y su texto, y lo que se escribia se queda: «${texto}»`, async () => {
    const chat = await abrirChat(sinRed, [SALUDO]);
    chat.elegir([FOTO]);
    chat.escribir(texto);
    chat.enviar();
    chat.escribir(OTRO);
    await asentar();
    assert.deepEqual(chat.ver(), { campo: [texto, OTRO].filter(Boolean).join(" "), fotos: 1 });
    chat.aparecen(guardado("m1", texto, { attachments: [{ path: "otra.jpg", tipo: "image" }] }));
    assert.equal(chat.ver().fotos, 1, "otra foto no prueba que esta saliera");
    chat.aparecen(guardado("m2", texto, { attachments: [{ path: "foto.jpg", tipo: "image" }] }));
    assert.deepEqual(chat.ver(), { campo: OTRO, fotos: 0 });
    assert.equal(chat.aviso(), "");
  });
}

const NO_LO_PRUEBAN: ReadonlyArray<readonly [string, Mensaje[], Mensaje[]]> = [
  ["uno propio que ya se veia", [SALUDO, guardado("m1", TEXTO)], []],
  ["uno propio de otro dia, al subir por la conversacion", [SALUDO], [guardado("m1", TEXTO, { created_at: "2026-12-20T10:00:00+00:00" })]],
  ["uno igual de la otra persona", [SALUDO], [guardado("m1", TEXTO, { autor_id: "u2" })]],
];
for (const [caso, iniciales, nuevos] of NO_LO_PRUEBAN) {
  test(`un mensaje igual no borra la caja si no es el que se mando: ${caso}`, async () => {
    const chat = await abrirChat(sinRed, iniciales);
    chat.escribir(TEXTO);
    chat.enviar();
    await asentar();
    chat.aparecen(...nuevos);
    assert.equal(chat.ver().campo, TEXTO);
    assert.equal(chat.aviso(), AVISO);
  });
}

test("si la persona ya cambio el texto devuelto, no se le borra; el aviso si se quita", async () => {
  const chat = await abrirChat(sinRed);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  chat.escribir(`${TEXTO}..`);
  chat.aparecen(guardado("m1", TEXTO));
  assert.equal(chat.ver().campo, `${TEXTO}..`);
  assert.equal(chat.aviso(), "");
});

test("lo que se vuelve a mandar desde la caja deja de estar devuelto", async () => {
  const { enviar, envios } = aMano();
  const chat = await abrirChat(enviar);
  chat.escribir(TEXTO);
  chat.enviar();
  envios[0]?.seCorta();
  await asentar();
  chat.escribir(`${TEXTO} ${OTRO}`);
  chat.enviar();
  chat.escribir(TEXTO);
  chat.aparecen(guardado("m1", TEXTO));
  assert.equal(chat.ver().campo, TEXTO, "esto lo escribio la persona despues");
});

/** Dos envios seguidos, TEXTO (o el que se diga) y luego otro, todavia sin respuesta. */
async function dosEnCamino(primero = TEXTO, segundo = OTRO) {
  const { enviar, envios } = aMano();
  const chat = await abrirChat(enviar, [SALUDO]);
  for (const texto of [primero, segundo]) {
    chat.escribir(texto);
    chat.enviar();
    await asentar();
  }
  const [uno, dos] = envios;
  assert.ok(uno && dos);
  return { chat, uno, dos };
}

for (const alReves of [false, true]) {
  test(`fallan dos seguidos: primero el primero y al final lo que se escribe${alReves ? ", aunque el segundo falle antes" : ""}`, async () => {
    const { chat, uno, dos } = await dosEnCamino();
    chat.escribir("Gracias");
    for (const envio of alReves ? [dos, uno] : [uno, dos]) {
      envio.rechaza();
      await asentar();
    }
    assert.equal(chat.ver().campo, `${TEXTO} ${OTRO} Gracias`);
  });
}

for (const [salio, queda] of [[TEXTO, OTRO], [OTRO, TEXTO], ["Hola", "Hola"]] as const) {
  test(`de dos devueltos solo se retira el que salio: «${salio}» y queda «${queda}»`, async () => {
    const { chat, uno, dos } = await dosEnCamino(...(salio === OTRO ? [queda, salio] as const : [salio, queda] as const));
    uno.seCorta();
    dos.seCorta();
    await asentar();
    chat.aparecen(guardado("m1", salio));
    chat.aparecen();
    assert.equal(chat.ver().campo, queda);
    assert.equal(chat.aviso(), AVISO, "del que queda todavia no se sabe");
  });
}

for (const alReves of [false, true]) {
  test(`dos iguales: el que si se confirmo no prueba que el otro saliera${alReves ? ", aunque se confirme despues" : ""}`, async () => {
    const { chat, uno, dos } = await dosEnCamino("Hola", "Hola");
    for (const terminar of alReves ? [dos.seCorta, () => uno.sale("m1")] : [() => uno.sale("m1"), dos.seCorta]) {
      terminar();
      await asentar();
      chat.ver();
    }
    assert.equal(chat.ver().campo, "Hola");
    assert.equal(chat.aviso(), AVISO);
  });
}

for (const alReves of [false, true]) {
  test(`al ver salir uno queda el motivo del que el servidor rechazo${alReves ? ", aunque el corte llegara despues" : ""}`, async () => {
    const { chat, uno, dos } = await dosEnCamino();
    for (const terminar of alReves ? [uno.rechaza, dos.seCorta] : [uno.seCorta, dos.rechaza]) {
      terminar();
      await asentar();
    }
    chat.aparecen(guardado("m1", alReves ? OTRO : TEXTO));
    assert.equal(chat.ver().campo, alReves ? TEXTO : OTRO);
    assert.equal(chat.aviso(), "Demasiados mensajes");
  });
}

test("si salio, tambien se reconoce cuando el servidor le quito algo parecido a una etiqueta", async () => {
  const chat = await abrirChat(sinRed, [SALUDO]);
  chat.escribir("Mándalo a <ana@example.invalid> hoy");
  chat.enviar();
  await asentar();
  chat.aparecen(guardado("m1", "Mándalo a  hoy"));
  assert.equal(chat.ver().campo, "");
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
});

test("si la foto no llega a subir, no pisa el envio que volvio antes, y ver salir ese no se la lleva", async () => {
  const { enviar, envios } = aMano();
  const subida: { falla: () => void } = { falla: nada };
  const chat = await abrirChat(enviar, [SALUDO], () => new Promise((_, no) => { subida.falla = () => no(new Error("no se pudo subir una de ellas.")); }));
  chat.escribir("Hola");
  chat.enviar();
  chat.elegir([FOTO]);
  chat.escribir("Hola");
  chat.enviar();
  envios[0]?.seCorta();
  await asentar();
  subida.falla();
  await asentar();
  assert.deepEqual(chat.ver(), { campo: "Hola Hola", fotos: 1 });
  chat.aparecen(guardado("m1", "Hola"));
  chat.aparecen(guardado("m2", "Hola"));
  assert.deepEqual(chat.ver(), { campo: "Hola", fotos: 1 }, "la foto nunca salio: ningun mensaje lo prueba");
  assert.match(chat.aviso(), /no se pudo subir una de ellas/);
});

test("si una foto no sale y ya se habia elegido otra, no se pierde ninguna", async () => {
  const { enviar, envios } = aMano();
  const chat = await abrirChat(enviar);
  chat.elegir([FOTO]);
  chat.enviar();
  await asentar();
  chat.elegir([new File(["y"], "otra.jpg")]);
  envios[0]?.rechaza();
  await asentar();
  assert.equal(chat.ver().fotos, 2);
});

test("las fotos solo se borran del almacen si el servidor dijo que no: tras un corte el mensaje pudo salir con ellas", async () => {
  // Con otra cuenta, un corte llega como el aviso generico (sin-texto-del-fallo.ts).
  const sinMotivo: Enviar = async () => ({ error: "No se pudo enviar el mensaje" });
  for (const [fallar, borradas] of [[rechazado, ["foto.jpg"]], [sinRed, []], [sinMotivo, []]] as const) {
    const chat = await abrirChat(fallar);
    chat.elegir([FOTO]);
    chat.enviar();
    await asentar();
    assert.equal(chat.ver().fotos, 1);
    assert.deepEqual(chat.borradas, borradas);
  }
});

test("una respuesta rapida entra en la caja sin enviarse; se envia hasta el siguiente Enter", async () => {
  const enviados: string[] = [];
  const chat = await abrirChat(async (_chat, texto) => { enviados.push(texto); return { data: { id: "m1" } }; }, [], undefined, [
    { id: "r1", nombre: "Horario", texto: "Abrimos de 9 a 6." },
  ]);
  chat.escribir("/hor");
  await asentar();
  chat.enter();
  assert.equal(chat.ver().campo, "Abrimos de 9 a 6.");
  assert.deepEqual(enviados, []);
  chat.enter();
  await asentar();
  assert.deepEqual(enviados, ["Abrimos de 9 a 6."]);
  assert.equal(chat.ver().campo, "");
});
