/**
 * Un enlace que abre la app llega a quien lo atiende, tambien si el sistema la
 * habia cerrado.
 *
 * Se monta el layout raiz REAL con sus tres oyentes reales (navegacion, avisos y
 * regreso de Auth) y, en la portada, el proveedor de sesion y el registro de la
 * cuenta reales. Lo nativo es un doble que hace lo mismo que Capacitor 8.4
 * (Plugin.java, CAPPlugin.m, Bridge.java y AppPlugin):
 *
 *   - el enlace que llega sin nadie escuchando se guarda, y se le da SOLO al
 *     primero que escucha;
 *   - cargar una pagina quita los oyentes de la anterior;
 *   - el puente contesta en orden;
 *   - getLaunchUrl() da en Android el enlace que creo la app, siempre el mismo, y
 *     en iPhone el ultimo que se abrio, que puede ser el puente del token de push;
 *   - Android, si recrea la app que habia cerrado, entrega otra vez ese enlace.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const SITIO = "https://vicinomarket.com";
const RECUPERAR = encodeURIComponent("/reset-password?next=%2F");
const TERMINOS = `${SITIO}/terminos`;
const PRIVACIDAD = `${SITIO}/privacidad?desde=correo`;
/** Auth devuelve esta misma direccion para cualquier enlace vencido. */
const VENCIDO = `${SITIO}/auth/callback-server?error=access_denied&error_code=otp_expired&next=${RECUPERAR}`;
const BUENO = `${SITIO}/auth/callback-server?code=uno&next=${RECUPERAR}`;
/** El regreso de Google: Android pudo cerrar la app mientras esa ventana estaba abierta. */
const GOOGLE = "vicino://auth/callback?code=google";
/** El regreso de conectar una red, tambien desde el navegador del telefono. */
const conexion = (comprobante: string) => `vicino://app/vender/redes#conexion=${comprobante}`;

const EXPLICA_QUE_VENCIO = /^\/forgot-password\?(.*&)?error=enlace_vencido/;
const CONTRASENA_NUEVA = /^\/reset-password\?next=%2F$/;

type Plataforma = "android" | "ios";
type OyenteNativo = (evento: { url: string }) => void;
interface Sesion { user: { id: string } }
type AlCambiarSesion = (evento: string, sesion: Sesion | null) => void;
type Componente = (props: Record<string, unknown>) => unknown;

const unTurno = () => new Promise<void>((seguir) => setImmediate(seguir));
const asentar = async () => { for (let i = 0; i < 60; i++) await unTurno(); };

/** El lado nativo: sobrevive a las recargas y muere con el proceso. */
function capacitor(plataforma: Plataforma) {
  let oyentes: readonly OyenteNativo[] = [];
  let guardados: readonly string[] = [];
  let ultimo: string | undefined;
  let pagina = 0;
  let envio: Promise<void> = Promise.resolve();

  /** Un mensaje a la pagina: en orden, cada uno en su turno. Si ya no esta, se pierde. */
  const enviar = (mensaje: () => void) => {
    const destinataria = pagina;
    envio = envio.then(unTurno).then(() => { if (destinataria === pagina) mensaje(); });
  };
  const abrir = (url: string) => {
    if (plataforma === "ios") ultimo = url;
    if (oyentes.length === 0) guardados = [...guardados, url];
    for (const oyente of oyentes) enviar(() => oyente({ url }));
  };

  return {
    abrir,
    paginaNueva: () => { pagina += 1; oyentes = []; },
    crear: (url?: string) => {
      oyentes = [];
      guardados = [];
      ultimo = url;
      if (url !== undefined) abrir(url);
    },
    App: {
      addListener: async (evento: string, oyente: OyenteNativo) => {
        if (evento === "appUrlOpen") {
          oyentes = [...oyentes, oyente];
          if (oyentes.length === 1) {
            for (const url of guardados) enviar(() => oyente({ url }));
            guardados = [];
          }
        }
        return { remove: async () => { oyentes = oyentes.filter((otro) => otro !== oyente); } };
      },
      getLaunchUrl: () => {
        const respuesta = ultimo === undefined ? undefined : { url: ultimo };
        return new Promise((contestar) => enviar(() => contestar(respuesta)));
      },
    },
  };
}

/** sessionStorage o localStorage. Sin `sirve`, el de un WebView que no deja guardar. */
function almacen(sirve: boolean) {
  const datos = new Map<string, string>();
  const abrir = () => {
    if (!sirve) throw new Error("sin almacenamiento");
    return datos;
  };
  return {
    getItem: (clave: string) => abrir().get(clave) ?? null,
    setItem: (clave: string, valor: string) => void abrir().set(clave, valor),
    removeItem: (clave: string) => void abrir().delete(clave),
    todo: () => JSON.stringify([...datos]),
  };
}

/** Los componentes del layout que se cargaron de verdad, en el orden en que se montan. */
function componentesReales(nodo: unknown): Componente[] {
  if (Array.isArray(nodo)) return nodo.flatMap(componentesReales);
  if (typeof nodo !== "object" || nodo === null || !("type" in nodo)) return [];
  const { type, props } = nodo as { type: unknown; props?: { children?: unknown } };
  const propio = typeof type === "function" && !type.name.startsWith("Vacio(") ? [type as Componente] : [];
  return [...propio, ...componentesReales(props?.children)];
}

/** Un telefono con la app instalada. */
function telefono(plataforma: Plataforma, { cuenta, guarda = true }: { cuenta?: string; guarda?: boolean } = {}) {
  const nativo = capacitor(plataforma);
  const localStorage = almacen(guarda);
  let sessionStorage = almacen(guarda);
  let sesion: Sesion | null = cuenta === undefined ? null : { user: { id: cuenta } };
  let alCambiarSesion: readonly AlCambiarSesion[] = [];
  let paginaViva = 0;
  /** A donde se va la pagina de ahora, si pidio una carga entera. */
  let salida: string | undefined;

  const app = {
    /** Donde quedo la persona. */
    ruta: "/",
    /** Cada pagina que se cargo entera. */
    cargas: [] as string[],
    /** A donde la mandaron sin recargar. */
    saltos: [] as string[],
    canjes: [] as string[],
    /** Cuantas veces se cerro el navegador que la app abrio encima. */
    cierres: 0,
    tokens: [] as unknown[],
    /** Como acaba el canje de un codigo. */
    canje: "bien" as "bien" | "rechazado" | "cortado",
    /** Lo que hace el telefono cuando la web lo registra para avisos. */
    alRegistrar: () => {},
  };

  const cambiarSesion = (nueva: Sesion | null) => {
    sesion = nueva;
    for (const oyente of alCambiarSesion) oyente(nueva ? "SIGNED_IN" : "SIGNED_OUT", nueva);
  };
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: sesion }, error: null }),
      onAuthStateChange: (oyente: AlCambiarSesion) => {
        alCambiarSesion = [...alCambiarSesion, oyente];
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      // Como auth-js: avisa del cambio de sesion antes de contestar, y un codigo
      // sirve una vez.
      exchangeCodeForSession: async (codigo: string) => {
        const gastado = app.canjes.includes(codigo);
        app.canjes.push(codigo);
        if (app.canje === "cortado") throw new Error("cortado");
        if (gastado || app.canje === "rechazado") return { error: { code: "flow_state_not_found" } };
        cambiarSesion({ user: { id: "ana" } });
        return { error: null };
      },
    },
    from: () => ({
      update: ({ fcm_token }: { fcm_token: unknown }) => ({
        eq: () => ({ select: async () => { app.tokens.push(fcm_token); return { data: [{ id: "ana" }], error: null }; } }),
      }),
    }),
  };

  /** Carga una pagina entera, y despues la que ella misma pida. */
  async function cargar(ruta: string): Promise<void> {
    const esta = ++paginaViva;
    nativo.paginaNueva();
    alCambiarSesion = [];
    salida = undefined;
    app.ruta = ruta;
    app.cargas.push(ruta);
    assert.ok(app.cargas.length < 8, `la app no deja de recargar: ${app.cargas.join(" → ")}`);

    // Una pagina que ya se va no navega: la carga entera gana.
    const seVa = () => esta !== paginaViva || salida !== undefined;
    const irse = (destino: string) => { if (!seVa()) salida = destino; };
    const saltar = (destino: string) => {
      if (seVa()) return;
      app.saltos.push(destino);
      app.ruta = destino;
    };
    const aqui = () => new URL(app.ruta, SITIO);
    const location = {
      origin: SITIO,
      get pathname() { return aqui().pathname; },
      get search() { return aqui().search; },
      get hash() { return aqui().hash; },
      get href() { return aqui().href; },
      set href(destino: string) { irse(destino); },
      replace: irse,
      reload: () => irse(app.ruta),
    };
    const clases = { add: () => {}, remove: () => {}, contains: () => false };
    const sinOyentes = { addEventListener: () => {}, removeEventListener: () => {} };
    const window = { ...sinOyentes, location, sessionStorage, localStorage, dispatchEvent: () => true, setTimeout: () => 0, clearTimeout: () => {} };
    const document = {
      ...sinOyentes,
      cookie: "",
      visibilityState: "visible",
      querySelector: () => null,
      body: { classList: clases },
      documentElement: { classList: clases, style: { setProperty: () => {} } },
    };

    // Cada componente se pinta una vez; los efectos corren al final y en orden.
    let efectos: ReadonlyArray<() => unknown> = [];
    const opciones = {
      globales: {
        window, document, location, sessionStorage, localStorage,
        navigator: { onLine: true },
        getComputedStyle: () => ({ getPropertyValue: () => "" }),
        MutationObserver: class { observe() {} disconnect() {} },
        // Las esperas de la app son para la red y el puente: aqui, un turno.
        setTimeout: (seguir: () => void) => setImmediate(seguir),
        clearTimeout: () => {},
        console: { log: () => {}, warn: () => {}, error: () => {} },
      },
      stubs: {
        react: {
          Suspense: "suspense",
          createContext: () => ({ Provider: "proveedor" }),
          useState: (inicial: unknown) => [typeof inicial === "function" ? inicial() : inicial, () => {}],
          useRef: (current: unknown) => ({ current }),
          useCallback: (fn: unknown) => fn,
          useEffect: (efecto: () => unknown) => { efectos = [...efectos, efecto]; },
        },
        "lucide-react": { Loader2: "svg" },
        sonner: { toast: () => {}, Toaster: "avisos" },
        "next/font/google": { Inter: () => ({ variable: "i" }), Outfit: () => ({ variable: "o" }) },
        "next/navigation": {
          useRouter: () => ({ push: saltar, replace: saltar, refresh: () => {} }),
          usePathname: () => aqui().pathname,
          useSearchParams: () => aqui().searchParams,
        },
        "@capacitor/core": {
          Capacitor: { isNativePlatform: () => true, getPlatform: () => plataforma, isPluginAvailable: () => false },
          registerPlugin: () => ({}),
          SystemBars: { setStyle: async () => {} },
          SystemBarsStyle: {},
        },
        "@capacitor/app": { App: nativo.App },
        // En iPhone lanza si no hay ninguno abierto.
        "@capacitor/browser": { Browser: { close: async () => { app.cierres += 1; if (plataforma === "ios") throw new Error("No active window to close!"); } } },
        "@capacitor/splash-screen": { SplashScreen: { hide: async () => {} } },
        "@capacitor/status-bar": { StatusBar: { setStyle: async () => {}, setBackgroundColor: async () => {} }, Style: {} },
        "@capacitor/keyboard": { Keyboard: { addListener: async () => ({ remove: async () => {} }) } },
        "@capacitor/push-notifications": {
          PushNotifications: {
            checkPermissions: async () => ({ receive: "granted" }),
            createChannel: async () => {},
            addListener: async () => ({ remove: async () => {} }),
            register: async () => { app.alRegistrar(); },
          },
        },
        "@/lib/supabase/client": { createClient: () => supabase },
        "@/lib/realtime/pausa-en-segundo-plano": { iniciarPausaNativa: () => ({ remove: async () => {} }) },
        "@/lib/realtime/canales-gestionados": { canalesGestionados: () => [] },
        "@/lib/observability/reportar": { reportarError: (error: unknown) => assert.fail(String(error)), reportarMensaje: () => {} },
        "@/lib/navigation/retorno-vender": { guardarOrigenVender: () => {} },
        "@/lib/navigation/retorno-comunidad": {
          COMMUNITY_NAVIGATION_UPDATED: "x",
          createCommunityNavigationObserver: () => ({ observe: () => {}, dispose: () => {} }),
        },
      },
    };

    const layout = await cargarReal<{ default: Componente }>("app/layout.tsx", {
      ...opciones,
      aislarEntrada: { reales: ["@/components/capacitor-init", "@/components/push-notification-init", "@/components/auth/oauth-url-listener"] },
    });
    const oyentes = componentesReales(layout.default({ children: null }));
    assert.equal(oyentes.length, 3, "el layout raiz monta los tres oyentes");
    for (const oyente of oyentes) oyente({});
    // La portada va dentro del layout, despues de los oyentes. Las pantallas de
    // Auth y las legales no llevan proveedor de sesion.
    if (aqui().pathname === "/") {
      const { SessionDataProvider } = await cargarReal<{ SessionDataProvider: Componente }>("components/layout/session-data-provider.tsx", opciones);
      SessionDataProvider({ userId: sesion?.user.id ?? "", revision: "", children: null });
      if (sesion !== null) {
        const { RegistroCuentaActiva } = await cargarReal<{ RegistroCuentaActiva: Componente }>("components/cuentas/registro-cuenta-activa.tsx", opciones);
        RegistroCuentaActiva({ cuenta: { userId: sesion.user.id, email: "", nombre: "", username: "", foto: null }, renderId: "" });
      }
    }
    for (const efecto of efectos) efecto();
    await seguir();
  }

  async function seguir(): Promise<void> {
    await asentar();
    if (salida !== undefined) await cargar(salida);
  }

  return Object.assign(app, {
    cargar,
    recargar: () => cargar(app.ruta),
    /** Todo lo que la web dejo guardado en el telefono. */
    guardado: () => sessionStorage.todo() + localStorage.todo(),
    /**
     * El sistema crea la app desde cero. `creadaCon` es el enlace con el que la
     * creo: Android lo entrega otra vez si la recrea, y detras los que `tocan`.
     */
    async nacer({ creadaCon, tocan = [] }: { creadaCon?: string; tocan?: string | readonly string[] } = {}): Promise<void> {
      sessionStorage = almacen(guarda);
      nativo.crear(creadaCon);
      for (const url of [tocan].flat()) nativo.abrir(url);
      await cargar("/");
    },
    /** Sigue abierta desde antes de publicar esto: la web de entonces ya abrio `nacioCon`, y lo dejo `anotado`. */
    async seguirAbierta({ nacioCon, anotado, en }: { nacioCon: string; anotado: readonly [string, string]; en: string }): Promise<void> {
      nativo.crear(nacioCon);
      await nativo.App.addListener("appUrlOpen", () => {});
      sessionStorage = almacen(guarda);
      sessionStorage.setItem(...anotado);
      await cargar(en);
    },
    /** Tocan un enlace con la app viva. */
    async tocar(url: string): Promise<void> {
      nativo.abrir(url);
      await seguir();
    },
    /** iPhone mato la pagina en segundo plano, no la app: el enlace la encuentra recargando. */
    async tocarConLaPaginaMuerta(url: string): Promise<void> {
      nativo.paginaNueva();
      nativo.abrir(url);
      await cargar(app.ruta);
    },
    /** Llega el token de push por el puente del AppDelegate. */
    recibirToken: (token: string) => nativo.abrir(`vicino://fcm-token/${token}`),
    /** Entra una cuenta por otro camino, o se cierra la que habia. */
    async cambiarSesion(id: string | null): Promise<void> {
      cambiarSesion(id === null ? null : { user: { id } });
      await seguir();
    },
  });
}

for (const [enlace, url, destino] of [
  ["a una pagina", TERMINOS, /^\/terminos$/],
  ["de correo vencido", VENCIDO, EXPLICA_QUE_VENCIO],
  ["de correo bueno", BUENO, CONTRASENA_NUEVA],
  ["de Google", GOOGLE, /^\/confirmar-cuenta\?next=%2F$/],
] as const) {
  test(`Android cerro la app en segundo plano: tocan un enlace ${enlace} y se abre`, async () => {
    const app = telefono("android");
    await app.nacer({ tocan: url });
    assert.match(app.ruta, destino);
  });
}

test("Android recrea la app con el enlace de la primera vez: gana el que acaban de tocar, y el viejo no vuelve", async () => {
  // El codigo, tambien sin anotar: el que canjeo la web de antes de publicar esto.
  for (const [viejo, loAbrioEstaWeb, canjes] of [[PRIVACIDAD, true, []], [BUENO, true, ["uno"]], [BUENO, false, []]] as const) {
    const app = telefono("android");
    if (loAbrioEstaWeb) await app.nacer({ creadaCon: viejo });
    await app.nacer({ creadaCon: viejo, tocan: TERMINOS });
    assert.deepEqual(app.cargas.slice(-2), ["/", "/terminos"]);
    assert.deepEqual(app.canjes, canjes);

    await app.cargar("/chat");
    assert.equal(app.ruta, "/chat");
    assert.deepEqual(app.canjes, canjes);
  }
});

test("dos toques al mismo correo mientras abre la app: vale el codigo del primero, no el aviso del segundo", async () => {
  for (const plataforma of ["android", "ios"] as const) {
    for (const tocan of [[VENCIDO], [TERMINOS, VENCIDO]]) {
      const app = telefono(plataforma);
      await app.nacer({ creadaCon: BUENO, tocan });
      assert.deepEqual(app.canjes, ["uno"], plataforma);
      assert.match(app.ruta, CONTRASENA_NUEVA, plataforma);

      await app.recargar();
      assert.match(app.ruta, CONTRASENA_NUEVA, plataforma);
    }
  }
});

test("un enlace a una pagina con «error» en su direccion no es un aviso de Auth: se abre", async () => {
  const app = telefono("android");
  await app.nacer({ creadaCon: BUENO, tocan: `${TERMINOS}?error=x` });
  assert.equal(app.ruta, "/terminos?error=x");
  assert.deepEqual(app.canjes, []);
});

test("Android recrea la app con un codigo ya usado y tocan un enlace vencido: se explica", async () => {
  const app = telefono("android");
  await app.nacer({ creadaCon: BUENO });
  await app.nacer({ creadaCon: BUENO, tocan: VENCIDO });
  assert.deepEqual(app.canjes, ["uno"]);
  assert.match(app.ruta, EXPLICA_QUE_VENCIO);
});

test("el enlace que abre la app se abre una vez, aunque despues recargue", async () => {
  for (const plataforma of ["android", "ios"] as const) {
    const app = telefono(plataforma);
    await app.nacer({ creadaCon: PRIVACIDAD });
    assert.deepEqual(app.cargas, ["/", "/privacidad?desde=correo"], plataforma);

    await app.cargar("/chat");
    assert.equal(app.ruta, "/chat", plataforma);
  }
});

test("al publicar esto, una app que sigue abierta no repite el enlace que ya abrio la web de antes", async () => {
  for (const [nacioCon, anotado] of [
    [PRIVACIDAD, ["vicino:launch-url-consumida", PRIVACIDAD]],
    [VENCIDO, [`vicino:auth-regreso:${VENCIDO}`, "1"]],
  ] as const) {
    const app = telefono("android");
    await app.seguirAbierta({ nacioCon, anotado, en: "/chat" });
    assert.deepEqual(app.cargas, ["/chat"]);
    assert.deepEqual(app.saltos, []);
  }
});

test("de vuelta de conectar una red: se cierra el navegador, se abre una vez y su comprobante no se guarda", async () => {
  for (const plataforma of ["android", "ios"] as const) {
    const app = telefono(plataforma, { cuenta: "ana" });
    await app.nacer();
    // Tambien el segundo viaje: su enlace es otro aunque lleve a la misma pantalla.
    for (const [viaje, comprobante] of ["primer-comprobante", "segundo-comprobante"].entries()) {
      await app.tocar(conexion(comprobante));
      assert.equal(app.ruta, `/vender/redes#conexion=${comprobante}`, plataforma);
      assert.equal(app.cierres, viaje + 1, plataforma);
    }

    // El telefono mato la app durante el viaje: el enlace la crea, y al recargar no se repite.
    await app.nacer({ creadaCon: conexion("tercer-comprobante") });
    assert.equal(app.ruta, "/vender/redes#conexion=tercer-comprobante", plataforma);
    await app.cargar("/chat");
    assert.equal(app.ruta, "/chat", plataforma);
    assert.doesNotMatch(app.guardado(), /comprobante/, plataforma);
  }
});

test("un enlace a una pagina no cierra nada", async () => {
  const app = telefono("android");
  await app.nacer({ creadaCon: PRIVACIDAD, tocan: TERMINOS });
  assert.equal(app.cierres, 0);
});

test("sin almacenamiento, el enlace que abre la app no la deja recargando", async () => {
  const app = telefono("android", { guarda: false });
  await app.nacer({ creadaCon: PRIVACIDAD });
  assert.deepEqual(app.cargas, ["/", "/privacidad?desde=correo"]);
});

test("con la app abierta se abre cada enlace que tocan, tambien uno que ya se abrio", async () => {
  for (const plataforma of ["android", "ios"] as const) {
    const app = telefono(plataforma);
    await app.nacer();
    for (const url of [TERMINOS, PRIVACIDAD, TERMINOS]) await app.tocar(url);
    assert.deepEqual(app.cargas, ["/", "/terminos", "/privacidad?desde=correo", "/terminos"], plataforma);
  }
});

test("iPhone mato la pagina en segundo plano: el segundo enlace vencido tambien se explica", async () => {
  const app = telefono("ios");
  await app.nacer();
  await app.tocar(VENCIDO);
  assert.equal(app.saltos.length, 1);

  await app.tocarConLaPaginaMuerta(VENCIDO);
  assert.equal(app.saltos.length, 2);
  assert.match(app.ruta, EXPLICA_QUE_VENCIO);
});

test("un enlace bueno de recuperar llega a «Cambia tu contraseña», y la portada no recarga encima", async () => {
  for (const cuenta of [undefined, "beto"]) {
    const cerrada = telefono("ios", { cuenta });
    await cerrada.nacer({ creadaCon: BUENO });
    const abierta = telefono("ios", { cuenta });
    await abierta.nacer();
    await abierta.tocar(BUENO);

    for (const app of [cerrada, abierta]) {
      assert.deepEqual(app.canjes, ["uno"]);
      assert.deepEqual(app.cargas, ["/"]);
      assert.match(app.ruta, CONTRASENA_NUEVA);
    }
  }
});

test("si el enlace no sirvio, entrar por otro camino vuelve a recargar la portada", async () => {
  for (const canje of ["rechazado", "cortado"] as const) {
    const app = telefono("android");
    app.canje = canje;
    await app.nacer();
    await app.tocar(BUENO);
    assert.match(app.ruta, /error=/, canje);

    await app.cargar("/");
    await app.cambiarSesion("ana");
    assert.deepEqual(app.cargas, ["/", "/", "/"], canje);
  }
});

test("de vuelta en la portada tras un enlace bueno, si se cierra la sesion se manda a identificarse", async () => {
  const app = telefono("android");
  await app.nacer({ creadaCon: BUENO });
  await app.cargar("/");
  await app.cambiarSesion(null);
  assert.equal(app.ruta, "/login?next=%2F");
});

test("Android recrea la app con un enlace de correo que ya se uso: no lo canjea otra vez ni dice que fallo", async () => {
  for (const [canje, primera] of [["bien", CONTRASENA_NUEVA], ["rechazado", /error=/]] as const) {
    const app = telefono("android");
    app.canje = canje;
    await app.nacer({ creadaCon: BUENO });
    assert.match(app.ruta, primera, canje);

    await app.nacer({ creadaCon: BUENO });
    assert.equal(app.ruta, "/", canje);
    assert.deepEqual(app.canjes, ["uno"], canje);
  }
});

test("en iPhone el token de avisos se guarda y nunca se abre como un enlace", async () => {
  const app = telefono("ios", { cuenta: "ana" });
  app.alRegistrar = () => app.recibirToken("token-fcm");
  await app.nacer({ creadaCon: TERMINOS });
  assert.deepEqual(app.cargas, ["/", "/terminos"]);
  assert.deepEqual([...new Set(app.tokens)], ["token-fcm"]);

  // Ahora el ultimo «enlace» que se abrio es el del token.
  await app.recargar();
  assert.deepEqual(app.cargas, ["/", "/terminos", "/terminos"]);
});
