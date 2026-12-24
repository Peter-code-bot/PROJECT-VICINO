/**
 * Entrar con Google o con Apple desde «Iniciar sesión» y desde «Crear cuenta».
 *
 * En la app la pantalla sigue montada mientras la persona está con Google o Apple.
 * El motivo de un fallo regresa en la dirección, y no se veía: tocar el botón ya lo
 * había dado por leído. Y cada intento guarda su propia clave encima de la anterior,
 * así que dos toques seguidos pueden dejar la entrada sin la que le toca.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../lib/pruebas/pintar-cliente";

type Entrar = (destino?: string) => Promise<{ error?: string }>;
type Proveedores = typeof import("../components/auth/botones-de-proveedor");
interface Opciones {
  archivo: string;
  exporta: string;
  app?: boolean;
  /** Con qué navegador; sin él, el de Node, que no es el de otra app. */
  userAgent?: string;
  direccion?: string;
  google?: Entrar;
  apple?: Entrar;
}

const LOGIN = { archivo: "app/(auth)/login/login-form.tsx", exporta: "LoginForm" };
const REGISTRO = { archivo: "app/(auth)/register/register-form.tsx", exporta: "RegisterForm" };
const CANCELADO = "/login?error=access_denied&next=%2Fbuscar";
const CANCELASTE = "Cancelaste el inicio de sesión o el proveedor denegó el acceso.";
const entra: Entrar = async () => ({});
/** El navegador interno de Android. También es el de la app de VICINO. */
const INTERNO = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.58 Mobile Safari/537.36";
const INSTAGRAM = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23F84 Instagram 444.0.0.31.65 (iPhone18,3; iOS 26_5_2; en_US; en; scale=3.00; 1206x2622; IABMV/1; 1047335181) NW/7 Safari/604.1";

/** Monta la pantalla. `regresar` hace lo que el oyente de la app: cambiar la dirección sin desmontarla. */
async function abrir({ archivo, exporta, app = false, userAgent, direccion = "/login", google = entra, apple = entra }: Opciones) {
  const pintor = pintorDeCliente();
  const oyentes = new Map<string, (evento: { persisted: boolean }) => void>();
  let actual = new URL(direccion, "https://vicino.invalid");
  const proveedores = await cargarReal<Proveedores>("components/auth/botones-de-proveedor.tsx");
  const modulo = await cargarReal<Record<string, () => unknown>>(archivo, {
    aislarEntrada: {
      reales: [
        "@/hooks/use-entrar-con-proveedor", "@/lib/auth/mensaje-error-login", "@/lib/auth/destino-seguro", "@/lib/auth/con-tope",
        "@/lib/cuentas/agregando-cuenta", "@/lib/traer-a-la-vista",
      ],
    },
    stubs: {
      react: {
        ...pintor.react,
        useEffect: (efecto: () => unknown) => void efecto(),
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/navigation": {
        useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
        useSearchParams: () => new URLSearchParams(actual.search),
      },
      "@/components/auth/botones-de-proveedor": proveedores,
      "@capacitor/core": { Capacitor: { isNativePlatform: () => app } },
      "@/lib/auth/native-oauth": { signInWithGoogle: google, signInWithApple: apple },
      "@/lib/auth/contexto-temporal": {
        useCorreoAuth: () => (pintor.react.useState as (inicial: string) => unknown)(""),
        guardarCorreoAuth: () => undefined, limpiarCorreoAuth: () => undefined, hrefAuth: (ruta: string) => ruta,
      },
    },
    globales: {
      // Sin `unref`, los 10 s de espera retienen el proceso de pruebas.
      setTimeout: (tarea: () => void, ms: number) => setTimeout(tarea, ms).unref(),
      ...(userAgent && { navigator: { userAgent } }),
      window: {
        history: { replaceState: (_estado: unknown, _titulo: string, ruta: string) => { actual = new URL(ruta, actual); } },
        addEventListener: (nombre: string, atender: (evento: { persisted: boolean }) => void) => oyentes.set(nombre, atender),
        removeEventListener: () => undefined,
      },
    },
  });
  const pantalla = pintor.montar(modulo[exporta] as () => unknown, undefined);
  const boton = (nombre: string) => {
    const arbol = pantalla.arbol();
    // Al crear la cuenta, los dos botones los pinta un componente aparte.
    const aparte = buscarElementos(arbol, proveedores.BotonesDeProveedor)
      .map(({ props }) => proveedores.BotonesDeProveedor(props as never));
    const encontrado = buscarElementos([arbol, aparte], "button")
      .find((b) => String(b.props?.["aria-label"] ?? textoDe(b)).trim() === nombre);
    assert.ok(encontrado, `falta el botón «${nombre}»`);
    return encontrado.props as { disabled?: boolean; onClick: () => unknown };
  };
  return {
    regresar: (ruta: string) => { actual = new URL(ruta, actual); },
    direccion: () => `${actual.pathname}${actual.search}`,
    aviso: () => buscarPorProp(pantalla.arbol(), "role", "alert").map((props) => textoDe(props.children)).join(" "),
    /** Lo que React llama cuando el aviso ya está en la pantalla. */
    alSalirElAviso: (recuadro: object) => (buscarPorProp(pantalla.arbol(), "role", "alert")[0]?.ref as ((recuadro: object) => void) | undefined)?.(recuadro),
    /** Con la misma llave, React no pone otro recuadro: solo le cambia el texto. */
    llaveDelAviso: () => buscarElementos(pantalla.arbol(), "div").find((div) => div.props?.role === "alert")?.key,
    escribir: (campo: string, valor: string) => {
      const [props] = buscarPorProp(pantalla.arbol(), "id", campo);
      (props?.onChange as (evento: object) => void)({ target: { value: valor } });
    },
    tocar: (nombre: string) => boton(nombre).onClick(),
    apagados: () => ["Google", "Continuar con Apple"].filter((nombre) => boton(nombre).disabled === true),
    volverConAtras: (persisted: boolean) => oyentes.get("pageshow")?.({ persisted }),
  };
}

for (const nombre of ["Google", "Continuar con Apple"]) {
  test(`en la app, si se cancela con «${nombre}» se dice, también la segunda vez`, async () => {
    const pantalla = await abrir({ ...LOGIN, app: true, direccion: "/login?next=%2Fbuscar" });
    for (const vez of ["primera", "segunda"]) {
      await pantalla.tocar(nombre);
      assert.equal(pantalla.aviso(), "", `al volver a intentarlo (${vez}) no queda el aviso anterior`);
      pantalla.regresar(CANCELADO);
      assert.equal(pantalla.aviso(), CANCELASTE, `${vez} vez`);
    }
  });
}

test("en la app, si la ventana no se abre y nadie contesta, a los 10 s se puede repetir", async (t) => {
  // En Android puede pasar al tocar de nuevo justo después de cerrarla: la ventana que se
  // destruye borra a quién avisar y `Browser.open` no contesta nunca.
  const google = espia<[string?]>();
  const pantalla = await abrir({
    ...LOGIN, app: true,
    google: (destino) => { google(destino); return new Promise(() => undefined); },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  void pantalla.tocar("Google");
  t.mock.timers.tick(9_999);
  assert.deepEqual(pantalla.apagados(), ["Google", "Continuar con Apple"]);
  t.mock.timers.tick(1);
  assert.deepEqual(pantalla.apagados(), []);
  void pantalla.tocar("Google");
  assert.equal(google.llamadas.length, 2);
});

test("en la web, la espera de un intento que ya terminó no suelta el siguiente", async (t) => {
  const pantalla = await abrir(LOGIN);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await pantalla.tocar("Google");
  t.mock.timers.tick(7_000);
  pantalla.volverConAtras(true);
  await pantalla.tocar("Google");
  t.mock.timers.tick(5_000);
  assert.deepEqual(pantalla.apagados(), ["Google", "Continuar con Apple"], "van 12 s del primero y 5 s del segundo");
  t.mock.timers.tick(5_000);
  assert.deepEqual(pantalla.apagados(), [], "a los 10 s la página sigue aquí: se puede repetir");
});

test("en la app de VICINO Google sí se abre, aunque su navegador también sea interno", async () => {
  const google = espia<[string?]>();
  const pantalla = await abrir({
    ...LOGIN, app: true, userAgent: `${INTERNO} VICINO-Android`,
    google: async (destino) => { google(destino); return {}; },
  });
  await pantalla.tocar("Google");
  assert.equal(google.llamadas.length, 1);
  assert.equal(pantalla.aviso(), "");
});

test("si no se sabe qué app es, Google tampoco se abre y se dice sin nombrarla", async () => {
  const pantalla = await abrir({ ...LOGIN, userAgent: INTERNO, google: async () => assert.fail("no debe abrir Google") });
  await pantalla.tocar("Google");
  assert.equal(pantalla.aviso(), "Google no deja entrar desde el navegador de otra app. Abre VICINO en tu navegador para seguir.");
});

test("al escribir se quita el motivo, sin perder a dónde iba la persona", async () => {
  const pantalla = await abrir({ ...LOGIN, direccion: CANCELADO });
  assert.equal(pantalla.aviso(), CANCELASTE);
  pantalla.escribir("password", "x");
  assert.equal(pantalla.aviso(), "");
  assert.equal(pantalla.direccion(), "/login?next=%2Fbuscar");
});

test("dentro de otra app, el motivo sale en otro recuadro aunque el anterior viniera en la dirección", async () => {
  const pantalla = await abrir({ ...LOGIN, userAgent: INSTAGRAM, direccion: CANCELADO });
  assert.equal(pantalla.aviso(), CANCELASTE);
  const anterior = pantalla.llaveDelAviso();
  await pantalla.tocar("Google");
  assert.equal(pantalla.aviso(), "Google no deja entrar desde Instagram. Abre VICINO en tu navegador para seguir.");
  // Next tarda en quitar `?error=`: cuando llega el motivo, el recuadro anterior sigue en la pantalla.
  assert.notEqual(pantalla.llaveDelAviso(), anterior);
});

for (const [donde, formulario] of [["Iniciar sesión", LOGIN], ["Crear cuenta", REGISTRO]] as const) {
  test(`${donde}: dos toques seguidos hacen un solo intento, y el otro proveedor espera`, async () => {
    const google = espia<[string?]>();
    const apple = espia<[string?]>();
    let abrio!: (resultado: { error?: string }) => void;
    const pantalla = await abrir({
      ...formulario, app: true,
      google: (destino) => { google(destino); return new Promise((listo) => { abrio = listo; }); },
      apple: async (destino) => { apple(destino); return {}; },
    });
    const primero = pantalla.tocar("Google");
    void pantalla.tocar("Google");
    void pantalla.tocar("Continuar con Apple");
    assert.deepEqual([google.llamadas.length, apple.llamadas.length], [1, 0]);
    assert.deepEqual(pantalla.apagados(), ["Google", "Continuar con Apple"]);

    // Google se abre encima: si la persona lo cierra, aquí tiene que poder seguir.
    abrio({});
    await primero;
    assert.deepEqual(pantalla.apagados(), []);
  });

  test(`${donde}: dentro de otra app Google no se abre, lo dice y deja repetir; Apple sí se abre`, async () => {
    const google = espia<[string?]>();
    const apple = espia<[string?]>();
    const pantalla = await abrir({
      ...formulario, userAgent: INSTAGRAM,
      google: async (destino) => { google(destino); return {}; },
      apple: async (destino) => { apple(destino); return {}; },
    });
    for (const vez of ["primera", "segunda"]) {
      await pantalla.tocar("Google");
      assert.equal(pantalla.aviso(), "Google no deja entrar desde Instagram. Abre VICINO en tu navegador para seguir.", `${vez} vez`);
      assert.deepEqual(pantalla.apagados(), [], `${vez} vez`);
    }
    await pantalla.tocar("Continuar con Apple");
    assert.deepEqual([google.llamadas.length, apple.llamadas.length], [0, 1]);
    assert.equal(pantalla.aviso(), "", "el aviso de Google no se queda");
  });

  test(`${donde}: el motivo sale arriba y los botones están abajo, así que se trae a la vista`, async () => {
    const pantalla = await abrir({ ...formulario, userAgent: INSTAGRAM });
    await pantalla.tocar("Google");
    const traido = espia();
    pantalla.alSalirElAviso({ scrollIntoView: traido });
    assert.deepEqual(traido.llamadas, [[{ block: "nearest" }]], "y si ya se ve, no se mueve nada");
  });

  test(`${donde}: dentro de otra app, el aviso que ya estaba se quita antes de decir el motivo`, async () => {
    const pantalla = await abrir({ ...formulario, userAgent: INSTAGRAM });
    await pantalla.tocar("Google");
    const otraVez = pantalla.tocar("Google");
    // React pinta junto lo que cambia en el mismo toque: sería el mismo recuadro, y no se trae a la vista ni se vuelve a leer.
    assert.equal(pantalla.aviso(), "");
    await otraVez;
    assert.equal(pantalla.aviso(), "Google no deja entrar desde Instagram. Abre VICINO en tu navegador para seguir.");
  });

  test(`${donde}: si no se pudo abrir, lo dice y deja repetir`, async () => {
    const respuestas: Entrar[] = [
      async () => ({ error: "Error al conectar con Google. Intenta de nuevo." }),
      () => Promise.reject(new TypeError("Failed to fetch")),
    ];
    const pantalla = await abrir({ ...formulario, google: (destino) => respuestas.shift()!(destino) });
    await pantalla.tocar("Google");
    assert.equal(pantalla.aviso(), "Error al conectar con Google. Intenta de nuevo.");
    assert.deepEqual(pantalla.apagados(), []);
    await pantalla.tocar("Google");
    assert.equal(pantalla.aviso(), "No pudimos abrir Google. Revisa tu conexión e intenta de nuevo.");
    assert.deepEqual(pantalla.apagados(), []);
  });

  test(`${donde}: en la web los botones siguen apagados mientras se va la página, y sirven al regresar con «atrás»`, async () => {
    const pantalla = await abrir(formulario);
    await pantalla.tocar("Google");
    assert.deepEqual(pantalla.apagados(), ["Google", "Continuar con Apple"]);
    pantalla.volverConAtras(false);
    assert.deepEqual(pantalla.apagados(), ["Google", "Continuar con Apple"]);
    pantalla.volverConAtras(true);
    assert.deepEqual(pantalla.apagados(), []);
  });
}
