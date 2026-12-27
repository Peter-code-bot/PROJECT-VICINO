/**
 * Que token de push se guarda y cuando, con el hook real y el telefono de
 * mentira.
 *
 * SIN SESION (CAPACITOR-B). Firebase crea el token por su cuenta la primera vez
 * que se abre la app, antes de que nadie entre, y el plugin de Android lo
 * entrega por el mismo evento que el que si pedimos (MessagingService.onNewToken).
 * No hay donde guardarlo (fcm_token vive en profiles) y no se pierde nada: al
 * entrar, el hook registra el telefono y el token vuelve a llegar.
 *
 * EN IPHONE. El plugin entrega el token de APNs, que no sirve para FCM. El
 * bueno lo da la app cuando la web se lo pide (VicinoAvisos, desde la 1.2). Las
 * versiones anteriores lo mandan un momento despues por el puente del
 * AppDelegate, y se guarda solo como respuesta a un registro que acaba de pedir
 * la app.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../lib/pruebas/cargar-real";
import { EVENTO_PUSH_REGISTRAR } from "../lib/push/registro";

type Lectura = { data: { session: { user: { id: string } } | null }; error: Error | null };

const SIN_SESION: Lectura = { data: { session: null }, error: null };
const conSesion = (id: string): Lectura => ({ data: { session: { user: { id } } }, error: null });
const unTurno = () => new Promise((seguir) => setImmediate(seguir));
const asentar = async () => { for (let i = 0; i < 10; i++) await unTurno(); };

/** Como lo escribe AppDelegate.swift: el prefijo es un trato con la app nativa. */
const porElPuente = (token: string) => ({ url: `vicino://fcm-token/${token}` });

/** Lo que cambia de un telefono a otro. Sin nada, un Android con el permiso concedido. */
interface Telefono {
  plataforma?: "android" | "ios";
  /** Se consulta cada vez que la app mira el permiso. */
  permiso?: () => string | Promise<string>;
  /** El token que ya esperaba en el puente cuando la app empezo a escuchar. */
  tokenEnEspera?: string;
  /** El token que el puente entrega sin esperar a que register() termine. */
  tokenAlRegistrar?: string;
  /** Lo que contesta register(). Si falla, el telefono no se registro. */
  registrar?: () => void | Promise<void>;
  /** Lo que contesta VicinoAvisos.token(). Sin esto, la app es anterior al plugin. */
  pluginDeAvisos?: () => unknown;
  /** Lo que contesta la base al guardar. */
  guardado?: object;
}

interface Modulo {
  usePushNotifications: () => void;
  pedirPermisoPush: () => Promise<string>;
}

/** La app recien abierta. */
async function abrirApp(leerSesion: () => Lectura, telefono: Telefono = {}) {
  const { plataforma = "android", permiso = () => "granted", tokenEnEspera, tokenAlRegistrar, registrar = () => {}, pluginDeAvisos } = telefono;
  const guardado = telefono.guardado ?? { data: [{ id: "u1" }], error: null };
  const reportarError = espia<[unknown, Record<string, unknown>?]>();
  const reportarMensaje = espia();
  const register = espia<[]>();
  const pedirToken = espia<[]>();
  const guardados: Array<{ token: unknown; perfil: string }> = [];
  const consola: string[] = [];
  const anotar = (...partes: unknown[]) => { consola.push(partes.join(" ")); };
  const reloj = { ahora: 1_766_000_000_000 };
  const navegar = espia<[string]>();
  const toast = espia<[string, { description?: string; action?: { label: string; onClick: () => void } }]>();
  const ventana = Object.assign(new EventTarget(), { location: { pathname: "/" } });
  let entregarToken: (token: { value: string }) => Promise<void> = async () => assert.fail("el hook no escucha el token");
  let abrirEnlace: (enlace: { url: string }) => Promise<void> = async () => assert.fail("el hook no escucha el puente");
  let cambiarEstado: (estado: { isActive: boolean }) => void = () => assert.fail("el hook no escucha el primer plano");
  let fallarRegistro: (error: { error: string }) => void = () => assert.fail("el hook no escucha el fallo del registro");
  let recibirAviso: (aviso: object) => void = () => assert.fail("el hook no escucha los avisos con la app abierta");
  let tocarAviso: (toque: object) => void = () => assert.fail("el hook no escucha el toque de un aviso");
  const listener = { remove: async () => {} };

  const { usePushNotifications: montar, pedirPermisoPush } = await cargarReal<Modulo>("hooks/usePushNotifications.ts", {
    stubs: {
      react: { useRef: (current: unknown) => ({ current }), useEffect: (efecto: () => void) => { efecto(); } },
      "next/navigation": { useRouter: () => ({ push: navegar, refresh: () => {} }) },
      sonner: { toast },
      "@capacitor/core": {
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => plataforma,
          isPluginAvailable: (nombre: string) => nombre === "VicinoAvisos" && pluginDeAvisos !== undefined,
        },
        registerPlugin: (nombre: string) => {
          assert.equal(nombre, "VicinoAvisos");
          return { token: async () => { pedirToken(); return pluginDeAvisos?.(); } };
        },
      },
      "@capacitor/app": {
        App: {
          addListener: async (evento: string, oyente: never) => {
            if (evento === "appStateChange") cambiarEstado = oyente;
            if (evento === "appUrlOpen") {
              abrirEnlace = oyente;
              // Lo que el sistema tenia guardado se entrega en cuanto hay quien escuche.
              if (tokenEnEspera) void abrirEnlace(porElPuente(tokenEnEspera));
            }
            return listener;
          },
        },
      },
      "@capacitor/push-notifications": {
        PushNotifications: {
          checkPermissions: async () => ({ receive: await permiso() }),
          requestPermissions: async () => ({ receive: await permiso() }),
          createChannel: async () => {},
          register: async () => {
            register();
            await registrar();
            void entregarToken({ value: plataforma === "ios" ? "token-de-apns" : "token-pedido" });
            if (tokenAlRegistrar) void abrirEnlace(porElPuente(tokenAlRegistrar));
          },
          addListener: async (evento: string, oyente: never) => {
            if (evento === "registration") entregarToken = oyente;
            if (evento === "registrationError") fallarRegistro = oyente;
            if (evento === "pushNotificationReceived") recibirAviso = oyente;
            if (evento === "pushNotificationActionPerformed") tocarAviso = oyente;
            return listener;
          },
        },
      },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: {
            getSession: async () => leerSesion(),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          },
          from: () => ({
            update: ({ fcm_token }: { fcm_token: unknown }) => ({
              eq: (_columna: string, perfil: string) => ({
                select: async () => { guardados.push({ token: fcm_token, perfil }); return guardado; },
              }),
            }),
          }),
        }),
      },
      "@/lib/observability/reportar": { reportarError, reportarMensaje },
    },
    globales: {
      window: ventana,
      Date: { now: () => reloj.ahora },
      // Los reintentos esperan un segundo cada uno: aqui, un turno.
      setTimeout: (seguir: () => void) => setImmediate(seguir),
      console: { log: anotar, warn: anotar, error: anotar },
    },
  });
  montar();
  await asentar();
  return {
    reportarError, reportarMensaje, register, pedirToken, guardados, consola, reloj, ventana, pedirPermisoPush, navegar, toast,
    entregarToken: (value: string) => entregarToken({ value }),
    entregarPorElPuente: (token: string) => abrirEnlace(porElPuente(token)),
    fallarRegistro: () => fallarRegistro({ error: "sin conexion con APNs" }),
    recibirAviso: (data: object) => recibirAviso({ title: "Pago al recibir de $1,250.00", body: "Se acabó el plazo.", data }),
    tocarAviso: (data: object) => tocarAviso({ notification: { data } }),
    salir: () => cambiarEstado({ isActive: false }),
    volver: async () => { cambiarEstado({ isActive: true }); await asentar(); },
  };
}

test("sin sesion el token se descarta sin avisar, y al entrar el telefono queda guardado", async () => {
  let lectura = SIN_SESION;
  const app = await abrirApp(() => lectura);

  await app.entregarToken("token-de-firebase");
  assert.deepEqual(app.guardados, []);
  assert.deepEqual(app.reportarMensaje.llamadas, []);
  assert.deepEqual(app.reportarError.llamadas, []);

  lectura = conSesion("u1");
  app.ventana.dispatchEvent(new Event(EVENTO_PUSH_REGISTRAR));
  await asentar();
  assert.deepEqual(app.guardados, [{ token: "token-pedido", perfil: "u1" }]);
});

test("si la sesion no se pudo leer, se avisa con la causa: la persona puede estar dentro", async () => {
  const causa = new Error("Failed to fetch");
  const app = await abrirApp(() => ({ data: { session: null }, error: causa }));

  await app.entregarToken("token-de-firebase");
  assert.deepEqual(app.guardados, []);
  assert.equal(app.reportarError.llamadas.length, 1);
  const [error, pista] = app.reportarError.llamadas[0] ?? [];
  assert.equal(error, causa);
  assert.equal(pista?.level, "warning");
});

test("si la base rechaza el token, se sigue reportando como error", async () => {
  const rechazo = Object.assign(new Error("permission denied"), { code: "42501", details: null, hint: null });
  const app = await abrirApp(() => conSesion("u1"), { guardado: { data: null, error: rechazo } });

  // El del arranque ya fallo sus tres intentos; este es otro token.
  const antes = app.reportarError.llamadas.length;
  await app.entregarToken("token-nuevo");
  assert.equal(app.reportarError.llamadas.length, antes + 1);
  const [error, pista] = app.reportarError.llamadas.at(-1) ?? [];
  assert.equal(error, rechazo);
  assert.equal(pista?.level, undefined);
});

test("en iPhone se guarda el token de FCM que responde al registro, y no el de APNs", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
  assert.equal(app.register.llamadas.length, 1);
  assert.deepEqual(app.guardados, []);

  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone tambien se guarda si llega antes de que register() termine", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", tokenAlRegistrar: "token-fcm" });
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone se guarda el token que llega tras conceder el permiso en la pantalla que lo pide", async () => {
  let permiso = "prompt";
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", permiso: () => permiso });
  assert.equal(app.register.llamadas.length, 0);

  permiso = "granted";
  assert.equal(await app.pedirPermisoPush(), "concedido");
  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone conceder el permiso registra dos veces, porque el dialogo saca de la app, y se guarda una", async () => {
  let permiso = "prompt";
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", permiso: () => permiso });
  app.salir();
  permiso = "granted";
  await Promise.all([app.pedirPermisoPush(), app.volver()]);
  assert.equal(app.register.llamadas.length, 2);

  await app.entregarPorElPuente("token-fcm");
  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone cada registro vale para una entrega; lo demas se descarta y se anota sin el token", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
  await app.entregarPorElPuente("token-fcm");
  await app.entregarPorElPuente("token-repetido");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
  assert.match(app.consola.at(-1) ?? "", /descartado/);
  assert.doesNotMatch(app.consola.join("\n"), /token-(fcm|repetido)/);

  // Al volver a la app se registra otra vez, y esa respuesta si se guarda.
  await app.volver();
  await app.entregarPorElPuente("token-renovado");
  assert.deepEqual(app.guardados.at(-1), { token: "token-renovado", perfil: "u1" });
});

test("en iPhone el token que ya esperaba al abrir la app no responde a ningun registro", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", tokenEnEspera: "token-anterior" });
  assert.deepEqual(app.guardados, []);

  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone el registro vence a los 30 segundos, y tambien si atrasan la hora del telefono", async () => {
  for (const [pasan, cuantos] of [[29_999, 1], [30_000, 0], [-1, 0]] as const) {
    const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
    app.reloj.ahora += pasan;
    await app.entregarPorElPuente("token-fcm");
    assert.equal(app.guardados.length, cuantos, `pasan ${pasan} ms`);
  }
});

test("en iPhone un registro que falla deja de contar", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
  app.fallarRegistro();
  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, []);
});

test("en iPhone el registro deja de contar al salir de la app, y al volver se pide otra vez", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
  app.salir();
  await app.entregarPorElPuente("token-fuera");
  assert.deepEqual(app.guardados, []);

  await app.volver();
  assert.equal(app.register.llamadas.length, 2);
  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone no se guarda nada si ya no hay permiso de avisos", async () => {
  let permiso = "granted";
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", permiso: () => permiso });
  permiso = "denied";
  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, []);
});

test("en iPhone cuenta si el registro estaba pedido al llegar el token, no al terminar de leer el permiso", async () => {
  const permisos: Array<Promise<string>> = [];
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", permiso: () => permisos.shift() ?? "granted" });
  await app.entregarPorElPuente("token-fcm");

  // La siguiente lectura del permiso tarda, y mientras tanto la app se registra.
  let contestar: (permiso: string) => void = () => assert.fail("nadie leyo el permiso");
  permisos.push(new Promise((seguir) => { contestar = seguir; }));
  const suelto = app.entregarPorElPuente("token-suelto");
  await app.volver();
  contestar("granted");
  await suelto;
  await asentar();
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone, si el registro lanza un error, no queda ninguna entrega esperandose", async () => {
  const roto = new Error("el puente no contesta");
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", registrar: () => { throw roto; } });
  // El fallo se sigue avisando: cerrar la espera no se lo traga.
  assert.equal(app.reportarError.llamadas.length, 1);
  assert.equal(app.reportarError.llamadas[0]?.[0], roto);

  await app.entregarPorElPuente("token-suelto");
  assert.deepEqual(app.guardados, []);
});

test("en iPhone, de dos registros encimados, el que falla no se lleva la entrega del otro", async () => {
  for (const [fallan, cuantos] of [[[1], 1], [[2], 1], [[1, 2], 0]] as const) {
    let permiso = "prompt";
    let vez = 0;
    const app = await abrirApp(() => conSesion("u1"), {
      plataforma: "ios",
      permiso: () => permiso,
      // Contesta cuando ya se pidieron los dos.
      registrar: async () => {
        const falla = fallan.some((n) => n === vez + 1);
        vez += 1;
        await asentar();
        if (falla) throw new Error("el puente no contesta");
      },
    });

    // Conceder el permiso registra dos veces: la pantalla que lo pide y la vuelta a la app.
    permiso = "granted";
    await Promise.all([app.pedirPermisoPush(), app.volver()]);
    await asentar();
    assert.equal(app.register.llamadas.length, 2);

    await app.entregarPorElPuente("token-fcm");
    assert.equal(app.guardados.length, cuantos, `fallan ${fallan.join(" y ")}`);
  }
});

test("en iPhone un registro viejo sin respuesta no tapa al nuevo", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
  app.reloj.ahora += 31_000;
  app.ventana.dispatchEvent(new Event(EVENTO_PUSH_REGISTRAR));
  await asentar();
  assert.equal(app.register.llamadas.length, 2);

  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en iPhone una entrega vacia no gasta el registro", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios" });
  await app.entregarPorElPuente("");
  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
});

test("en Android el puente no cuenta: el token llega por el evento del plugin", async () => {
  const app = await abrirApp(() => conSesion("u1"));
  assert.deepEqual(app.guardados, [{ token: "token-pedido", perfil: "u1" }]);

  await app.entregarPorElPuente("token-fcm");
  assert.deepEqual(app.guardados, [{ token: "token-pedido", perfil: "u1" }]);
});

test("en iPhone con el plugin de avisos, el token es la respuesta a la pregunta de la web", async () => {
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", pluginDeAvisos: () => ({ token: "token-fcm" }) });
  assert.equal(app.register.llamadas.length, 1);
  assert.equal(app.pedirToken.llamadas.length, 1);
  assert.deepEqual(app.guardados, [{ token: "token-fcm", perfil: "u1" }]);
  assert.doesNotMatch(app.consola.join("\n"), /token-fcm/);
});

test("en iPhone con el plugin, el puente de las versiones anteriores ya no cuenta", async () => {
  const app = await abrirApp(() => conSesion("u1"), {
    plataforma: "ios",
    pluginDeAvisos: () => ({ token: "token-fcm" }),
    tokenAlRegistrar: "token-suelto",
  });
  await app.volver();
  await app.entregarPorElPuente("token-suelto");
  await asentar();
  assert.deepEqual([...new Set(app.guardados.map(({ token }) => token))], ["token-fcm"]);
});

test("en iPhone con el plugin, si Firebase no da el token se avisa y no se guarda nada", async () => {
  const roto = new Error("Firebase no entrego el token de avisos");
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", pluginDeAvisos: () => { throw roto; } });
  assert.deepEqual(app.guardados, []);
  assert.equal(app.reportarError.llamadas.length, 1);
  const [error, pista] = app.reportarError.llamadas[0] ?? [];
  assert.equal(error, roto);
  assert.equal(pista?.level, "warning");
});

test("en iPhone con el plugin, una respuesta sin token no se guarda y se avisa", async () => {
  for (const respuesta of [undefined, null, {}, { token: "" }, { token: 7 }]) {
    const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", pluginDeAvisos: () => respuesta });
    assert.deepEqual(app.guardados, [], JSON.stringify(respuesta));
    assert.equal(app.reportarError.llamadas.length, 1, JSON.stringify(respuesta));
  }
});

test("en iPhone con el plugin, al volver a la app se pide otra vez y se guarda el renovado", async () => {
  const tokens = ["token-fcm", "token-renovado"];
  const app = await abrirApp(() => conSesion("u1"), { plataforma: "ios", pluginDeAvisos: () => ({ token: tokens.shift() }) });
  app.salir();
  await app.volver();
  assert.deepEqual(app.guardados.map(({ token }) => token), ["token-fcm", "token-renovado"]);
});

test("en iPhone con el plugin, sin sesion no se registra ni se pide el token", async () => {
  const app = await abrirApp(() => SIN_SESION, { plataforma: "ios", pluginDeAvisos: () => ({ token: "token-fcm" }) });
  assert.equal(app.register.llamadas.length, 0);
  assert.equal(app.pedirToken.llamadas.length, 0);
  assert.deepEqual(app.guardados, []);
});

const CHAT = "11111111-1111-4111-8111-111111111111";
/** Lo que trae al teléfono un aviso de pagos: el enlace de una oferta, y en el id lo que abre de verdad. */
const deUnPago = (recordId: string) => ({ tipo: "solicitud_oferta", url: "/?feed=solicitudes", recordId });

test("tocar un aviso de pagos abre su chat, o donde se atienden las alertas; los demás siguen con su enlace", async () => {
  const app = await abrirApp(() => conSesion("u1"));
  app.tocarAviso(deUnPago(`pago-chat:${CHAT}:0a1b2c3d4e5f`));
  app.tocarAviso(deUnPago("pago-alerta:0a1b2c3d4e5f"));
  app.tocarAviso({ url: `/solicitudes/${CHAT}`, recordId: CHAT });
  app.tocarAviso({ url: "/?feed=solicitudes" });
  // Un enlace de fuera no mueve a nadie.
  app.tocarAviso({ url: "https://otro.example/", recordId: CHAT });
  assert.deepEqual(app.navegar.llamadas, [[`/chat/${CHAT}`], ["/admin/pagos"], [`/solicitudes/${CHAT}`], ["/?feed=solicitudes"]]);
});

test("con la app abierta, un aviso de pagos sale arriba con un botón que abre su chat, salvo si ya está ahí", async () => {
  const app = await abrirApp(() => conSesion("u1"));
  const aviso = deUnPago(`pago-chat:${CHAT}:0a1b2c3d4e5f`);
  app.recibirAviso(aviso);
  assert.equal(app.toast.llamadas.length, 1);
  const [titulo, dice] = app.toast.llamadas[0]!;
  assert.deepEqual([titulo, dice.description, dice.action?.label], ["Pago al recibir de $1,250.00", "Se acabó el plazo.", "Ver"]);
  assert.deepEqual(app.navegar.llamadas, [], "solo con el toque");
  dice.action?.onClick();
  assert.deepEqual(app.navegar.llamadas, [[`/chat/${CHAT}`]]);

  app.ventana.location.pathname = `/chat/${CHAT}`;
  app.recibirAviso(aviso);
  assert.equal(app.toast.llamadas.length, 1);
});

test("en Android el plugin de avisos de iPhone no se consulta", async () => {
  const app = await abrirApp(() => conSesion("u1"), { pluginDeAvisos: () => ({ token: "token-fcm" }) });
  assert.equal(app.pedirToken.llamadas.length, 0);
  assert.deepEqual(app.guardados, [{ token: "token-pedido", perfil: "u1" }]);
});
