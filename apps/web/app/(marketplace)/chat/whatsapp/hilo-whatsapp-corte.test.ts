import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { MENSAJE_SIN_CONFIRMAR } from "../../../../lib/whatsapp/presentacion";

type Modulo = typeof import("./hilo-whatsapp");
type Props = Parameters<Modulo["HiloWhatsApp"]>[0];

const ANTES = "2026-12-01T10:00:00.123456+00:00";
const MENSAJES: Props["mensajes"] = [
  { id: "m1", direccion: "entrante", tipo: "text", texto: "Hola", estado: "recibido", error_codigo: null, marca_tiempo: ANTES },
];

/**
 * El hilo con memoria: lo que se guarda al pintar o al enviar se ve en la vuelta
 * siguiente. Como React, si algo cambia mientras se pinta, vuelve a pintar.
 */
async function abrirHilo(...respuestas: Array<() => Promise<object>>) {
  const memoria: unknown[] = [];
  let turno = 0;
  let cambio = false;
  const { HiloWhatsApp } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/hilo-whatsapp.tsx", {
    stubs: {
      react: {
        useEffect: () => {},
        useRef: (current: unknown) => ({ current }),
        useSyncExternalStore: () => true,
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
      "./actions": { responderWhatsApp: () => respuestas.shift()?.(), marcarLeidaWhatsApp: async () => ({ ok: true }) },
      "next/navigation": { useRouter: () => ({}) },
    },
    aislarEntrada: { reales: ["@/lib/whatsapp/presentacion", "@/lib/whatsapp/ventana", "@/lib/utils"] },
  });
  const pintar = (mensajes = MENSAJES) => {
    const props = {
      conversacionId: "11111111-1111-4111-8111-111111111111",
      nombre: "Clara",
      numero: "+5215512345678",
      ultimoEntranteAt: new Date().toISOString(),
      estadoCanal: "activo",
      errorCarga: false,
      mensajes,
    } as unknown as Props;
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      turno = 0;
      cambio = false;
      const arbol = HiloWhatsApp(props);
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
  ...MENSAJES,
  { id: "m2", direccion: "saliente", tipo: "text", texto: RESPUESTA, estado: "enviado", error_codigo: null, marca_tiempo: "2026-12-01T10:01:00.5+00:00", ...cambios },
];

test("si se va la red al responder un WhatsApp, lo escrito se queda y se dice que no se sabe si salio", async () => {
  const hilo = await abrirHilo(seCorta, async () => ({ ok: true }));
  await hilo.responder(` ${RESPUESTA} `);
  assert.deepEqual(hilo.ver(), { aviso: MENSAJE_SIN_CONFIRMAR, texto: ` ${RESPUESTA} ` });
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(), { aviso: null, texto: "" }, "el envio siguiente quita el aviso anterior");
});

test("tras el corte, si la respuesta aparece enviada en el hilo se quitan el aviso y el texto", async () => {
  for (const estado of ["enviado", "entregado", "leido"]) {
    const hilo = await abrirHilo(seCorta);
    await hilo.responder(` ${RESPUESTA} `);
    assert.deepEqual(hilo.ver(conRespuesta({ estado })), { aviso: null, texto: "" }, estado);
  }
});

test("tras el corte, si la respuesta aparece fallida el texto se queda para mandarlo otra vez", async () => {
  const hilo = await abrirHilo(seCorta);
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(conRespuesta({ estado: "fallido", error_codigo: 131047 })), { aviso: null, texto: RESPUESTA });
});

test("tras el corte, solo cuenta la respuesta que se estaba mandando", async () => {
  const casos: Record<string, Parameters<typeof conRespuesta>[0]> = {
    "sigue sin confirmar": { estado: "pendiente" },
    "una igual que ya estaba": { marca_tiempo: ANTES },
    "otra respuesta": { texto: "Otra cosa" },
    "el cliente escribio lo mismo": { direccion: "entrante", estado: "recibido" },
  };
  for (const [caso, cambios] of Object.entries(casos)) {
    const hilo = await abrirHilo(seCorta);
    await hilo.responder(RESPUESTA);
    assert.deepEqual(hilo.ver(conRespuesta(cambios)), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA }, caso);
  }
});

test("si al responder no habian cargado los mensajes, una respuesta vieja igual no quita el aviso", async () => {
  const hilo = await abrirHilo(seCorta);
  await hilo.responder(RESPUESTA, []);
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA });
});

test("lo que se escribe despues del corte no se borra", async () => {
  const hilo = await abrirHilo(seCorta);
  await hilo.responder(RESPUESTA);
  hilo.escribir("Otra respuesta");
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: null, texto: "Otra respuesta" });
});

test("la respuesta que se corto no quita el error de un envio posterior", async () => {
  const hilo = await abrirHilo(seCorta, async () => ({ ok: false, error: "Espera un momento." }));
  await hilo.responder(RESPUESTA);
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: "Espera un momento.", texto: RESPUESTA });
});

/** La memoria de la pestaña: sigue ahi cuando la pagina se recarga. */
function pestana(inicial: Record<string, string> = {}) {
  const guardado = new Map(Object.entries(inicial));
  return {
    guardado,
    getItem: (clave: string) => guardado.get(clave) ?? null,
    setItem: (clave: string, valor: string) => { guardado.set(clave, valor); },
    removeItem: (clave: string) => { guardado.delete(clave); },
  };
}

const CLARA = "11111111-1111-4111-8111-111111111111";

/**
 * El mismo hilo con sus efectos y su canal en vivo, para ver cuando vuelve a pedir
 * la pagina. El reloj es de mentira: lo adelanta cada prueba. Abrirlo otra vez con la
 * misma memoria es recargar la pagina.
 */
async function abrirEnVivo({ sesion = pestana() as object, mensajes = MENSAJES, conversacionId = CLARA } = {}) {
  type Efecto = { deps?: unknown[]; salir?: void | (() => void) };
  const memoria: unknown[] = [];
  const efectos: Array<() => void> = [];
  const avisos: Array<(cambio: object) => void> = [];
  let turno = 0;
  let enviando = false;
  let refrescos = 0;
  let arbol: unknown;
  let alConectar: (estado: string) => void = () => {};
  let acabar: { bien: (r: object) => void; mal: (e: Error) => void };
  const recordar = <T,>(inicial: () => T): { valor: T } => (memoria[turno++] ??= { valor: inicial() }) as { valor: T };
  const canal = {
    on: (_tipo: string, _filtro: object, alCambiar: (cambio: object) => void) => {
      avisos.push(alCambiar);
      return canal;
    },
    subscribe: (alCambiar: typeof alConectar = () => {}) => {
      alConectar = alCambiar;
    },
  };
  const router = { refresh: () => { refrescos += 1; } };
  const { HiloWhatsApp } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/hilo-whatsapp.tsx", {
    stubs: {
      react: {
        useEffect: (efecto: () => void | (() => void), deps: unknown[]) => {
          const previo = recordar<Efecto>(() => ({})).valor;
          if (previo.deps && deps.every((d, n) => Object.is(d, previo.deps?.[n]))) return;
          previo.deps = deps;
          efectos.push(() => {
            previo.salir?.();
            previo.salir = efecto();
          });
        },
        useRef: (current: unknown) => recordar(() => ({ current })).valor,
        useSyncExternalStore: () => true,
        useState: (inicial: unknown) => {
          const celda = recordar(() => (typeof inicial === "function" ? inicial() : inicial));
          return [celda.valor, (valor: unknown) => { celda.valor = typeof valor === "function" ? valor(celda.valor) : valor; }];
        },
        useTransition: () => [
          enviando,
          (accion: () => Promise<void>) => {
            enviando = true;
            pintar();
            void accion().then(() => {
              enviando = false;
              pintar();
            });
          },
        ],
      },
      "./actions": {
        responderWhatsApp: () => new Promise((bien, mal) => { acabar = { bien, mal }; }),
        marcarLeidaWhatsApp: async () => ({ ok: true }),
      },
      "next/navigation": { useRouter: () => router },
      "@/lib/supabase/client": { createClient: () => ({ channel: () => canal }) },
      "@/lib/realtime/canales-gestionados": {
        canalesGestionados: () => ({
          registrar: (_nombre: string, crear: (alcance: { vigente: () => boolean }) => void) => {
            crear({ vigente: () => true });
            return () => {};
          },
        }),
      },
    },
    aislarEntrada: { reales: ["@/lib/whatsapp/presentacion", "@/lib/whatsapp/ventana", "@/lib/whatsapp/borrador", "@/lib/utils"] },
    globales: { sessionStorage: sesion },
  });
  const props = {
    conversacionId,
    nombre: "Clara",
    numero: "+5215512345678",
    ultimoEntranteAt: new Date().toISOString(),
    estadoCanal: "activo",
    errorCarga: false,
    mensajes,
  } as unknown as Props;
  function pintar() {
    turno = 0;
    arbol = HiloWhatsApp(props);
    for (const efecto of efectos.splice(0)) efecto();
  }
  const llamar = (tipo: string, evento: string, dato: object) =>
    (buscarElementos(arbol, tipo)[0]?.props?.[evento] as (e: object) => void)(dato);
  const asentar = () => new Promise((listo) => setImmediate(listo));
  pintar();
  return {
    refrescos: () => refrescos,
    /** La base avisa de un cambio: un mensaje nuevo o un estado. */
    llegaUnCambio: () => avisos.forEach((avisar) => avisar({ eventType: "UPDATE", old: {} })),
    conexion: (estado: string) => alConectar(estado),
    responder: (value: string) => {
      llamar("textarea", "onChange", { target: { value } });
      pintar();
      llamar("form", "onSubmit", { preventDefault: () => {} });
    },
    contesta: async (respuesta: object) => {
      acabar.bien(respuesta);
      await asentar();
    },
    seCorta: async () => {
      acabar.mal(new TypeError("Failed to fetch"));
      await asentar();
    },
    escrito: () => {
      pintar();
      return buscarElementos(arbol, "textarea")[0]?.props?.value;
    },
    escribir: (value: string) => {
      llamar("textarea", "onChange", { target: { value } });
      pintar();
    },
    /** El aviso bajo la caja y lo escrito en ella, cuando ya no queda nada por pintar. */
    ver: () => {
      for (let vuelta = 0; vuelta < 4; vuelta++) pintar();
      return {
        aviso: buscarElementos(arbol, "span")[0]?.props?.children ?? null,
        texto: buscarElementos(arbol, "textarea")[0]?.props?.value,
      };
    },
  };
}

test("con una respuesta en camino no se vuelve a pedir la pagina: sin red, Next la recarga entera y se pierde lo escrito", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const hilo = await abrirEnVivo();
  hilo.responder(RESPUESTA);
  hilo.llegaUnCambio();
  t.mock.timers.tick(1000);
  assert.equal(hilo.refrescos(), 0, "con el envio en camino");
  hilo.llegaUnCambio();
  t.mock.timers.tick(100);
  await hilo.seCorta();
  t.mock.timers.tick(1000);
  assert.equal(hilo.refrescos(), 0, "tras el corte, ni lo que esperaba ni el aviso que llego justo antes");
  assert.equal(hilo.escrito(), RESPUESTA);
  hilo.llegaUnCambio();
  t.mock.timers.tick(300);
  assert.equal(hilo.refrescos(), 1, "un aviso nuevo prueba que ya hay red");
});

test("un aviso de justo antes de enviar tampoco recarga la pagina si se corta la red", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const hilo = await abrirEnVivo();
  hilo.llegaUnCambio();
  hilo.responder(RESPUESTA);
  t.mock.timers.tick(100);
  await hilo.seCorta();
  t.mock.timers.tick(1000);
  assert.equal(hilo.refrescos(), 0);
});

test("lo que llega con una respuesta en camino se pide en cuanto acaba, una vez", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  for (const respuesta of [{ ok: true }, { ok: false, error: "Espera un momento." }]) {
    const hilo = await abrirEnVivo();
    hilo.responder(RESPUESTA);
    hilo.llegaUnCambio();
    t.mock.timers.tick(1000);
    await hilo.contesta(respuesta);
    t.mock.timers.tick(1000);
    assert.equal(hilo.refrescos(), 1, JSON.stringify(respuesta));
    hilo.responder(RESPUESTA);
    await hilo.contesta(respuesta);
    t.mock.timers.tick(1000);
    assert.equal(hilo.refrescos(), 1, "un envio sin cambios nuevos no la pide otra vez");
  }
});

test("sin nada en camino, un cambio se pide a los 300 ms; al volver la conexion, tambien", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const hilo = await abrirEnVivo();
  hilo.llegaUnCambio();
  t.mock.timers.tick(299);
  assert.equal(hilo.refrescos(), 0);
  t.mock.timers.tick(1);
  assert.equal(hilo.refrescos(), 1);
  hilo.conexion("CHANNEL_ERROR");
  t.mock.timers.tick(1000);
  assert.equal(hilo.refrescos(), 1, "un canal caido no pide nada");
  hilo.conexion("SUBSCRIBED");
  t.mock.timers.tick(300);
  assert.equal(hilo.refrescos(), 2, "lo que paso sin conexion no se vuelve a avisar");
});

test("si la pagina se recarga, lo que se estaba escribiendo vuelve a su caja y a ninguna otra", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sesion = pestana();
  (await abrirEnVivo({ sesion })).escribir(RESPUESTA);
  assert.deepEqual((await abrirEnVivo({ sesion })).ver(), { aviso: null, texto: RESPUESTA });
  const deOtroCliente = await abrirEnVivo({ sesion, conversacionId: "22222222-2222-4222-8222-222222222222" });
  assert.deepEqual(deOtroCliente.ver(), { aviso: null, texto: "" });
});

test("si se recarga con una respuesta en camino, vuelve con la duda; si ya salio, la caja queda vacia", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  for (const seCortaAntes of [false, true]) {
    const sesion = pestana();
    const hilo = await abrirEnVivo({ sesion });
    hilo.responder(` ${RESPUESTA} `);
    if (seCortaAntes) await hilo.seCorta();
    assert.deepEqual((await abrirEnVivo({ sesion })).ver(), { aviso: MENSAJE_SIN_CONFIRMAR, texto: ` ${RESPUESTA} ` });
    assert.deepEqual((await abrirEnVivo({ sesion, mensajes: conRespuesta() })).ver(), { aviso: null, texto: "" });
    assert.equal(sesion.guardado.size, 0, "y ya no vuelve");
  }
});

test("si no habian cargado los mensajes, la duda tambien vuelve al recargar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sesion = pestana();
  (await abrirEnVivo({ sesion, mensajes: [] })).responder(RESPUESTA);
  assert.deepEqual((await abrirEnVivo({ sesion })).ver(), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA });
});

test("si es el servidor quien no sabe si salio, la duda tambien vuelve al recargar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sesion = pestana();
  const hilo = await abrirEnVivo({ sesion });
  hilo.responder(RESPUESTA);
  await hilo.contesta({ ok: false, error: MENSAJE_SIN_CONFIRMAR });
  assert.deepEqual((await abrirEnVivo({ sesion })).ver(), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA });
  assert.deepEqual((await abrirEnVivo({ sesion, mensajes: conRespuesta() })).ver(), { aviso: null, texto: "" });
});

test("lo que ya se envio no vuelve al recargar; lo que se rechazo, si, y sin la duda", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sesion = pestana();
  const hilo = await abrirEnVivo({ sesion });
  hilo.responder(RESPUESTA);
  await hilo.contesta({ ok: false, error: "Espera un momento." });
  assert.deepEqual((await abrirEnVivo({ sesion })).ver(), { aviso: null, texto: RESPUESTA });
  hilo.responder(RESPUESTA);
  await hilo.contesta({ ok: true });
  assert.equal(sesion.guardado.size, 0);
  assert.deepEqual((await abrirEnVivo({ sesion })).ver(), { aviso: null, texto: "" });
});

test("sin almacenamiento, o con algo ilegible guardado, el hilo funciona igual", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const falla = () => { throw new Error("SecurityError"); };
  const casos = [{ getItem: falla, setItem: falla, removeItem: falla }, { ...pestana(), getItem: () => "{no es json" }];
  for (const sesion of casos) {
    const hilo = await abrirEnVivo({ sesion });
    hilo.responder(RESPUESTA);
    assert.deepEqual(hilo.ver(), { aviso: null, texto: RESPUESTA });
    await hilo.contesta({ ok: true });
    assert.deepEqual(hilo.ver(), { aviso: null, texto: "" });
  }
});
