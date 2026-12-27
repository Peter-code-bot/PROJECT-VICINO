/**
 * Cuando crear la cuenta con correo no avanza, la pantalla dice qué pasa y ofrece ahí
 * mismo entrar con Google o con Apple: en el formulario y donde se escribe el código.
 *
 * Detrás van las acciones de verdad: lo que se lee aquí es lo que ellas contestan. Solo
 * se sustituyen el contador, la reserva, Supabase y la ventana de Google o Apple.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Proveedores = typeof import("../../../components/auth/botones-de-proveedor");
type Contador = (cubeta: string) => { ok: true } | { ok: false; error: string; segundos?: number };

const ANA = "ana@example.invalid";
const ESCRITO = { nombre: "Ana", email: ANA, password: "una-de-prueba" };
const DESTINO = "/buscar?q=mesa";
const OFRECE = "También puedes entrar con Google o con Apple.";
const TOPE = { ok: false, error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo." } as const;
const SIN_CONTADOR = { ok: false, error: "No pudimos comprobar el correo. Intenta de nuevo más tarde." } as const;

interface Opciones {
  contador?: Contador;
  reserva?: null;
  /** La sesión no se pudo comprobar. */
  sinSesion?: boolean;
  /** Con qué falla Supabase al registrar, al reenviar o al comprobar el código. */
  falla?: { status: number; message: string; code?: string };
  /** Hace cuántos segundos salió el código que se espera. */
  enviadoHace?: number;
  /** A dónde va al terminar. */
  destino?: string;
  /** Al crear la cuenta queda dentro, sin código. */
  conSesion?: boolean;
  /** Ya tiene sesión y agrega otra cuenta. */
  agregando?: boolean;
}

async function abrir(pantalla: "registro" | "codigo" | "entrar", opciones: Opciones = {}) {
  // Se leen en cada llamada: una prueba puede cambiarlas entre un intento y otro.
  const contar = async (_limite: unknown, cubeta: string) => (opciones.contador ?? (() => ({ ok: true })))(cubeta);
  const responder = async () => ({ data: { user: { identities: [{}] }, session: opciones.conSesion ? {} : null }, error: opciones.falla ?? null });
  const acciones = await cargarReal<object>("app/(auth)/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/rate-limit": { enforce: contar, enforceStrict: contar, getClientIp: () => "203.0.113.7" },
      "@/lib/auth/registro-exclusivo": {
        reservarRegistro: async () => (opciones.reserva === null ? null : { vigente: () => true, liberar: async () => undefined }),
      },
      "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async () => ({ data: false, error: null }) }) },
      "@/lib/supabase/server": {
        createClient: async () => ({ auth: { signUp: responder, resend: responder, verifyOtp: responder, signInWithPassword: responder } }),
      },
      "@/lib/session-auth": {
        usuarioOInvitado: async () => {
          if (opciones.sinSesion) throw new Error("Auth no contesta");
          return null;
        },
      },
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: () => undefined },
    },
  });

  const proveedores = await cargarReal<Proveedores>("components/auth/botones-de-proveedor.tsx");
  const pintor = pintorDeCliente();
  const abiertos: Array<[string, string?]> = [];
  const rutas: string[] = [];
  const llegadas: unknown[] = [];
  const CodigoInput = () => null;
  const [archivo, exporta] = {
    registro: ["app/(auth)/register/register-form.tsx", "RegisterForm"],
    codigo: ["app/(auth)/register/verificar-codigo.tsx", "VerificarCodigo"],
    entrar: ["app/(auth)/login/login-form.tsx", "LoginForm"],
  }[pantalla] as [string, string];
  const modulo = await cargarReal<Record<string, (props: object) => unknown>>(archivo, {
    aislarEntrada: {
      reales: ["@/hooks/use-entrar-con-proveedor", "@/lib/auth/con-tope", "@/lib/auth/destino-seguro", "@/lib/auth/otp-formato", "@/lib/auth/mensaje-error-login", "@/lib/auth/viene-a-vender", "@/lib/cuentas/agregando-cuenta", "@/lib/traer-a-la-vista"],
    },
    stubs: {
      react: { ...pintor.react, useCallback: (fn: unknown) => fn, useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "../actions": acciones,
      "@/components/auth/botones-de-proveedor": proveedores,
      "@/components/auth/codigo-input": { CodigoInput },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => true } },
      "@/lib/auth/native-oauth": {
        signInWithGoogle: async (destino?: string) => (abiertos.push(["google", destino]), {}),
        signInWithApple: async (destino?: string) => (abiertos.push(["apple", destino]), {}),
      },
      "@/lib/auth/contexto-temporal": {
        useCorreoAuth: () => (pintor.react.useState as (inicial: string) => unknown)(ANA),
        guardarCorreoAuth: () => undefined, limpiarCorreoAuth: () => undefined, hrefAuth: (ruta: string) => ruta,
      },
      "@/lib/auth/llegada": { anotarLlegada: (destino: unknown) => llegadas.push(destino) },
      "@/lib/auth/verificacion-pendiente": {
        leerPendiente: () => null, guardarPendiente: () => undefined, borrarPendiente: () => undefined,
        leerPendienteDesde: () => Date.now() - (opciones.enviadoHace ?? 0) * 1000,
      },
      "next/navigation": {
        useRouter: () => ({ push: (ruta: string) => rutas.push(`agrega ${ruta}`), replace: (ruta: string) => rutas.push(`reemplaza ${ruta}`), refresh: () => undefined }),
        useSearchParams: () => new URLSearchParams({ next: opciones.destino ?? DESTINO, ...(opciones.agregando && { agregar: "1" }) }),
      },
    },
    globales: {
      // Sin `unref`, las esperas retienen el proceso de pruebas.
      setTimeout: (tarea: () => void, ms: number) => setTimeout(tarea, ms).unref(),
      window: { addEventListener: () => undefined, removeEventListener: () => undefined },
    },
  });
  const pintada = pintor.montar(modulo[exporta]!, { email: ANA, destino: DESTINO, onCambiarCorreo: () => undefined, onVerificado: () => undefined });

  /** De arriba abajo: el error, los campos, el código y los botones de los proveedores. */
  function leer(nodo: unknown): string[] {
    if (Array.isArray(nodo)) return nodo.flatMap(leer);
    const { type, props } = (nodo ?? {}) as { type?: unknown; props?: Record<string, unknown> };
    if (type === proveedores.BotonesDeProveedor) return ["Google y Apple"];
    if (type === CodigoInput) return ["código"];
    if (props?.role === "alert") return ["error"];
    if (type === "input") return [String(props?.id)];
    return props ? leer(props.children) : [];
  }
  return {
    rutas,
    llegadas,
    enOrden: () => leer(pintada.arbol()),
    texto: () => textoDe(pintada.arbol()),
    /** Lo que React llama cuando el recuadro del error ya está en la pantalla. */
    alSalirElError: (recuadro: object) => (buscarPorProp(pintada.arbol(), "role", "alert")[0]?.ref as ((recuadro: object) => void) | undefined)?.(recuadro),
    async enviar() {
      for (const { props } of buscarElementos(pintada.arbol(), "input")) {
        (props?.onChange as (evento: object) => void)({ target: { value: ESCRITO[props?.id as keyof typeof ESCRITO] } });
      }
      const [formulario] = buscarElementos(pintada.arbol(), "form");
      await (formulario?.props?.onSubmit as (evento: object) => Promise<void>)({ preventDefault: () => undefined });
    },
    async escribirCodigo() {
      const [campo] = buscarElementos(pintada.arbol(), CodigoInput);
      await (campo?.props?.onCompleto as (valor: string) => Promise<void>)("123456");
    },
    pedirOtro: () => pintada.tocar("Enviar otro código"),
    /** Toca los dos botones que se ofrecen. */
    async tocarLosDos() {
      const [ofrecidos] = buscarElementos(pintada.arbol(), proveedores.BotonesDeProveedor);
      for (const boton of buscarElementos(proveedores.BotonesDeProveedor(ofrecidos?.props as never), "button")) {
        await (boton.props?.onClick as () => unknown)();
      }
      return abiertos;
    },
  };
}

const CAMPOS = ["nombre", "email", "password"];

const SE_ATORA: Array<[string, Opciones, string]> = [
  ["llega al tope", { contador: () => ({ ...TOPE, segundos: 372 }) }, "Demasiados intentos. Espera 7 minutos e intenta de nuevo."],
  ["llega al tope y no se sabe cuánto falta", { contador: () => TOPE }, "Demasiados intentos. Espera un momento e intenta de nuevo."],
  ["el contador no contesta", { contador: () => SIN_CONTADOR }, SIN_CONTADOR.error],
  ["no se puede reservar", { reserva: null }, "No pudimos comprobar el correo ahora. Espera un momento e intenta de nuevo."],
  ["el correo no sale", { falla: { status: 500, message: "Error sending confirmation email" } }, "No pudimos enviar el correo de confirmación en este momento. Espera unos minutos e intenta de nuevo."],
  ["ya no se mandan más correos", { falla: { status: 429, message: "email rate limit exceeded" } }, "Ahora mismo no podemos mandar más correos. Intenta de nuevo en una hora."],
  ["pide otro antes de tiempo", { falla: { status: 429, message: "For security purposes, you can only request this after 42 seconds." } }, "Espera unos momentos antes de solicitar otro registro. Si ya tienes cuenta, inicia sesión."],
];

for (const [caso, opciones, mensaje] of SE_ATORA) {
  test(`crear cuenta: si ${caso}, lo dice y ofrece Google y Apple junto al error`, async () => {
    const pantalla = await abrir("registro", opciones);
    assert.deepEqual(pantalla.enOrden(), [...CAMPOS, "Google y Apple"]);
    assert.ok(!pantalla.texto().includes(OFRECE));
    await pantalla.enviar();
    assert.ok(pantalla.texto().includes(mensaje), pantalla.texto());
    assert.ok(pantalla.texto().includes(OFRECE));
    assert.deepEqual(pantalla.enOrden(), ["error", "Google y Apple", ...CAMPOS], "una sola vez cada botón");
    assert.deepEqual(await pantalla.tocarLosDos(), [["google", DESTINO], ["apple", DESTINO]]);
  });
}

for (const [caso, opciones, mensaje] of [
  ["no se puede comprobar la sesión", { sinSesion: true }, "No pudimos comprobar tu sesión. Intenta de nuevo."],
  ["Supabase falla por otra cosa", { falla: { status: 500, message: "unexpected_failure" } }, "Error al crear la cuenta. Intenta de nuevo."],
  // Lo mismo que se lee al recuperarla: sin esto, la persona no sabe que lo que tiene que cambiar es su contraseña.
  ["la contraseña es débil", { falla: { status: 422, message: "Password should be at least 8 characters.", code: "weak_password" } }, "Esa contraseña es muy débil. Prueba con una más larga."],
] satisfies Array<[string, Opciones, string]>) {
  test(`crear cuenta: si ${caso}, los botones se quedan en su sitio`, async () => {
    const pantalla = await abrir("registro", opciones);
    await pantalla.enviar();
    assert.ok(pantalla.texto().includes(mensaje), pantalla.texto());
    assert.deepEqual(pantalla.enOrden(), ["error", ...CAMPOS, "Google y Apple"]);
  });
}

test("crear cuenta: cuando deja de estar atorado, los botones vuelven a su sitio", async () => {
  const opciones: Opciones = { contador: () => TOPE };
  const pantalla = await abrir("registro", opciones);
  await pantalla.enviar();
  opciones.contador = undefined;
  opciones.falla = { status: 422, message: "Signups not allowed" };
  await pantalla.enviar();
  assert.deepEqual(pantalla.enOrden(), ["error", ...CAMPOS, "Google y Apple"]);
});

test("código: al minuto sin que llegue se ofrecen Google y Apple, no antes", async () => {
  assert.deepEqual((await abrir("codigo", { enviadoHace: 20 })).enOrden(), ["código"]);
  const pantalla = await abrir("codigo", { enviadoHace: 60 });
  assert.deepEqual(pantalla.enOrden(), ["código", "Google y Apple"]);
  assert.ok(pantalla.texto().includes(OFRECE));
  assert.deepEqual(await pantalla.tocarLosDos(), [["google", DESTINO], ["apple", DESTINO]]);
});

test("código: si pedir otro llega al tope, dice cuánto esperar y sigue ofreciendo Google y Apple", async () => {
  const pantalla = await abrir("codigo", { enviadoHace: 60, contador: () => ({ ...TOPE, segundos: 2_590 }) });
  await pantalla.pedirOtro();
  assert.ok(pantalla.texto().includes("Has solicitado varios códigos para este correo. Espera 44 minutos o escríbenos."), pantalla.texto());
  assert.ok(pantalla.texto().includes("Puedes pedir otro en 43:10"), pantalla.texto());
  assert.deepEqual(pantalla.enOrden(), ["error", "código", "Google y Apple"]);
});

test("código: si ya no se mandan más correos, dice que es en una hora y sigue ofreciendo Google y Apple", async () => {
  const pantalla = await abrir("codigo", { enviadoHace: 60, falla: { status: 429, message: "email rate limit exceeded" } });
  await pantalla.pedirOtro();
  assert.ok(pantalla.texto().includes("Ahora mismo no podemos mandar más correos. Intenta de nuevo en una hora."), pantalla.texto());
  assert.deepEqual(pantalla.enOrden(), ["error", "código", "Google y Apple"]);
});

test("código: el error sale arriba y Google y Apple quedan abajo, así que se trae a la vista", async () => {
  const pantalla = await abrir("codigo", { enviadoHace: 60, contador: () => TOPE });
  await pantalla.pedirOtro();
  const traido = espia();
  pantalla.alSalirElError({ scrollIntoView: traido });
  assert.deepEqual(traido.llamadas, [[{ block: "nearest" }]]);
});

test("código: después de pedir otro se siguen ofreciendo, aunque haya salido bien", async () => {
  const pantalla = await abrir("codigo", { enviadoHace: 60 });
  await pantalla.pedirOtro();
  assert.ok(pantalla.texto().includes("Puedes pedir otro en 1:00"), pantalla.texto());
  assert.deepEqual(pantalla.enOrden(), ["código", "Google y Apple"]);
});

for (const [caso, opciones, mensaje, ofrece] of [
  ["llega al tope", { contador: () => ({ ...TOPE, segundos: 540 }) }, "Demasiados intentos con este correo. Espera 9 minutos y pide un código nuevo.", true],
  ["falla", { falla: { status: 500, message: "unexpected_failure" } }, "No pudimos verificar el código. Intenta de nuevo.", true],
  ["sale mal porque está mal escrito", { falla: { status: 403, message: "Token has expired or is invalid" } }, "Código incorrecto o vencido. Revísalo, o pide uno nuevo.", false],
] satisfies Array<[string, Opciones, string, boolean]>) {
  test(`código: si comprobarlo ${caso}, ${ofrece ? "se ofrecen" : "no se ofrecen"} Google y Apple`, async () => {
    const pantalla = await abrir("codigo", { enviadoHace: 20, ...opciones });
    await pantalla.escribirCodigo();
    assert.ok(pantalla.texto().includes(mensaje), pantalla.texto());
    assert.deepEqual(pantalla.enOrden(), ["error", "código", ...(ofrece ? ["Google y Apple"] : [])]);
  });
}

test("iniciar sesión: al tope también se leen los minutos", async () => {
  const pantalla = await abrir("entrar", { contador: () => ({ ...TOPE, segundos: 61 }) });
  await pantalla.enviar();
  assert.ok(pantalla.texto().includes("Demasiados intentos. Espera 2 minutos e intenta de nuevo."), pantalla.texto());
});

test("al entrar, la página de entrar no se queda detrás en el historial", async () => {
  const entrar = await abrir("entrar");
  await entrar.enviar();
  assert.deepEqual([entrar.rutas, entrar.llegadas], [[`reemplaza ${DESTINO}`], [DESTINO]]);

  const codigo = await abrir("codigo", { conSesion: true });
  await codigo.escribirCodigo();
  assert.deepEqual(codigo.rutas, [`reemplaza /confirmar-cuenta?next=${encodeURIComponent(DESTINO)}`]);
  assert.deepEqual(codigo.llegadas, [DESTINO]);

  const registro = await abrir("registro", { conSesion: true });
  await registro.enviar();
  assert.deepEqual([registro.rutas, registro.llegadas], [[`reemplaza ${DESTINO}`], [DESTINO]]);
});

test("al irse con Google o Apple se anota a dónde va a llegar", async () => {
  const pantalla = await abrir("registro");
  await pantalla.tocarLosDos();
  assert.deepEqual(pantalla.llegadas, [DESTINO, DESTINO]);
});

test("a quien llega a vender, el registro le dice que publicar es gratis; a los demás, lo de siempre", async () => {
  const vende = (await abrir("registro", { destino: "/empezar-a-vender" })).texto();
  assert.match(vende, /Vende en VICINO/);
  assert.match(vende, /Crea tu cuenta y publica gratis/);
  const compra = (await abrir("registro")).texto();
  assert.match(compra, /Únete a VICINO/);
  assert.doesNotMatch(compra, /Vende en VICINO|publica gratis/);
});

test("a quien llega a vender se le enseñan primero Google y Apple, y después su correo", async () => {
  for (const destino of ["/empezar-a-vender", "/vender"]) {
    const pantalla = await abrir("registro", { destino });
    assert.deepEqual(pantalla.enOrden(), ["Google y Apple", ...CAMPOS], destino);
    assert.match(pantalla.texto(), /o con tu correo\s*Nombre completo/);
    assert.doesNotMatch(pantalla.texto(), /o continuar con/);
    assert.deepEqual(await pantalla.tocarLosDos(), [["google", destino], ["apple", destino]]);
  }
});

for (const [quien, opciones] of [
  ["a los demás", {}],
  ["a quien agrega otra cuenta, aunque vaya a vender", { destino: "/empezar-a-vender", agregando: true }],
] satisfies Array<[string, Opciones]>) {
  test(`${quien} se le enseña primero el correo, como siempre`, async () => {
    const pantalla = await abrir("registro", opciones);
    assert.deepEqual(pantalla.enOrden(), [...CAMPOS, "Google y Apple"]);
    assert.match(pantalla.texto(), /Crear cuenta\s*o continuar con/);
    assert.doesNotMatch(pantalla.texto(), /o con tu correo/);
  });
}

test("si se atora quien llega a vender, ve lo mismo que los demás; si falla por otra cosa, los botones siguen arriba", async () => {
  const opciones: Opciones = { destino: "/empezar-a-vender", contador: () => TOPE };
  const pantalla = await abrir("registro", opciones);
  await pantalla.enviar();
  assert.deepEqual(pantalla.enOrden(), ["error", "Google y Apple", ...CAMPOS], "una sola vez cada botón");
  assert.ok(pantalla.texto().includes(OFRECE));
  assert.doesNotMatch(pantalla.texto(), /o con tu correo|o continuar con/);

  opciones.contador = undefined;
  opciones.falla = { status: 422, message: "Signups not allowed" };
  await pantalla.enviar();
  assert.deepEqual(pantalla.enOrden(), ["error", "Google y Apple", ...CAMPOS]);
  assert.ok(!pantalla.texto().includes(OFRECE));
  assert.match(pantalla.texto(), /o con tu correo\s*Nombre completo/);
});
