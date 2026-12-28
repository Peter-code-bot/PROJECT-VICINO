/**
 * «Continuar como»: entrar desde /login a una cuenta guardada sin su contraseña, o quitarla.
 *
 * El cambio de cuenta, «Quitar» y la lista guardada son los de verdad. Solo se sustituyen
 * React, Next, la acción de servidor y Supabase.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { actualizarTokens, buscarCuenta, guardarCuenta, quitarCuenta, type Cuenta } from "../../lib/cuentas/boveda";
import { instalarWindowFalso, type WindowFalso } from "../../lib/cuentas/pruebas-entorno";
import { revocarConCandado } from "../../lib/cuentas/revocar-guardada";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe, type ComponentePintado } from "../../lib/pruebas/pintar-cliente";

const LUPE = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";
const VENCIDA = new AuthApiError("Invalid Refresh Token", 400, "refresh_token_not_found");
const SIN_RED = new AuthRetryableFetchError("Failed to fetch", 0);

interface Opciones {
  destino?: string | null;
  /** Con qué contesta Supabase al probar la sesión guardada; sin esto, sirve. */
  falla?: AuthApiError | AuthRetryableFetchError;
  sinAccion?: boolean;
  /** Un fallo que nadie espera al tomar el candado de la cuenta. */
  truena?: boolean;
  /** Ya se está entrando con el formulario o con un proveedor. */
  bloqueado?: boolean;
  /** Auth no contesta al quitar una. */
  noQuita?: boolean;
  /** Con segundo factor, el nivel de su sesión guardada; sin esto, la cuenta no tiene. */
  aal?: "aal1" | "aal2";
}

const token = (aal: string) => `e30.${Buffer.from(JSON.stringify({ aal })).toString("base64url")}.firma`;

interface PropsConfirmacion {
  open: boolean;
  titulo: string;
  descripcion: string;
  children?: unknown;
  onConfirmar: () => void;
  restaurarFoco: () => void;
}

const nombreDe = (boton: { props?: Record<string, unknown> }) => String(boton.props?.["aria-label"] ?? textoDe(boton)).trim();
const apagados = (pantalla: ComponentePintado) =>
  buscarElementos(pantalla.arbol(), "button").filter(({ props }) => props?.disabled === true).map(nombreDe);
/** A quién ofrece entrar, sin los «Quitar». */
const ofrece = (pantalla: ComponentePintado) => pantalla.botones().filter((boton) => boton.startsWith("Continuar como "));

let pasos: string[];
/** La pantalla que se anota como la primera al entrar. */
let llegadas: unknown[];
let ventana: WindowFalso;
beforeEach(() => {
  pasos = [];
  llegadas = [];
  ventana = instalarWindowFalso();
  Object.assign(ventana, { location: { replace: (ruta: string) => pasos.push(`carga completa ${ruta}`) } });
  guardarCuenta({ userId: TIENDA, email: "tienda@example.invalid", nombre: "Tienda Lupe", username: "tiendalupe", foto: null, accessToken: "acceso-b", refreshToken: "refresco-b" }, 50);
  guardarCuenta({ userId: LUPE, email: "lupe@example.invalid", nombre: "Lupe", username: null, foto: null, accessToken: "acceso-a", refreshToken: "refresco-a" }, 100);
});

async function abrir({ destino = null, falla, sinAccion = false, truena = false, bloqueado = false, noQuita = false, aal }: Opciones = {}) {
  const pintor = pintorDeCliente();
  const setError = espia<[string]>();
  const setEmail = espia<[string]>();
  const puerto = {
    principal: {
      setSession: async (tokens: { refresh_token: string }) => {
        pasos.push(`entra ${tokens.refresh_token}`);
        return { data: { session: {} }, error: null };
      },
    },
    probar: async (tokens: { refreshToken: string }) => {
      if (falla) return { ok: false, clase: falla === VENCIDA ? "credencial" : "red", error: falla };
      const cuenta = aal ? { access_token: token(aal), user: { factors: [{ status: "verified" }] } } : { access_token: "nuevo", user: {} };
      return { ok: true, sesion: { ...cuenta, refresh_token: `${tokens.refreshToken}-nuevo` } };
    },
    boveda: { guardar: guardarCuenta, quitar: quitarCuenta, buscar: buscarCuenta },
    marcar: () => undefined,
    desmarcar: () => undefined,
    candado: async (_id: string, tarea: () => Promise<unknown>) => {
      if (truena) throw new Error("inesperado");
      return tarea();
    },
    reportar: () => undefined,
  };
  const ConfirmacionCuenta = () => null;
  const { ContinuarComo } = await cargarReal<{ ContinuarComo: (props: PropsContinuar) => unknown }>("components/cuentas/continuar-como.tsx", {
    globales: {
      localStorage: ventana.localStorage,
      document: { getElementById: (id: string) => ({ focus: () => pasos.push(`foco a ${id}`) }) },
      // Sin `unref`, los 10 s de espera retienen el proceso de pruebas.
      setTimeout: (tarea: () => void, ms: number) => setTimeout(tarea, ms).unref(),
    },
    stubs: {
      sonner: { toast: { success: (texto: string) => pasos.push(`aviso: ${texto}`), error: (texto: string) => pasos.push(`aviso de error: ${texto}`) } },
      "./confirmacion-cuenta": { ConfirmacionCuenta },
      react: {
        ...pintor.react,
        useMemo: (calcular: () => unknown) => calcular(),
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/navigation": { useRouter: () => ({ replace: (ruta: string) => pasos.push(`navega ${ruta}`) }) },
      "@/app/(auth)/confirmar-cuenta/acciones": {
        olvidarDesvios: async () => {
          pasos.push("olvida los desvíos");
          if (sinAccion) throw new TypeError("Failed to fetch");
        },
      },
      "@/lib/cuentas/puertos": {
        puertoCambioReal: () => puerto,
        reportarCuentas: (paso: string) => pasos.push(`reporta ${paso}`),
        revocarCuentaGuardada: (cuenta: Cuenta) => revocarConCandado(cuenta, {
          candado: (_id, tarea) => tarea(),
          revocar: async ({ refreshToken }) => {
            pasos.push(`cierra ${refreshToken}`);
            return noQuita ? { ok: false, clase: "red", error: SIN_RED } : { ok: true, yaInvalida: false };
          },
          buscar: buscarCuenta, quitar: quitarCuenta, guardar: guardarCuenta, actualizarTokens, olvidarPistas: () => undefined,
        }),
      },
      "@/components/ui/user-avatar": { UserAvatar: () => null },
      "@/lib/auth/llegada": { anotarLlegada: (ruta: unknown) => llegadas.push(ruta) },
    },
  });
  // La cuenta que entra la guarda /login, para no enviar el formulario mientras tanto.
  const useState = pintor.react.useState as <T>(inicial: T) => [T, (valor: T) => void];
  const pantalla = pintor.montar(() => {
    const [entrando, setEntrando] = useState<string | null>(null);
    return ContinuarComo({ destino, entrando, setEntrando, bloqueado, setError, setEmail });
  }, {});
  return {
    pantalla,
    setError,
    setEmail,
    confirmacion: () => buscarElementos(pantalla.arbol(), ConfirmacionCuenta)[0]?.props as unknown as PropsConfirmacion | undefined,
    pedirQuitar: (nombre: string, sigueEnPantalla = true) => {
      const boton = buscarPorProp(pantalla.arbol(), "aria-label", `Quitar ${nombre} de este dispositivo`)[0];
      const tocado = { isConnected: sigueEnPantalla, focus: () => pasos.push("foco al botón") };
      (boton?.onClick as (evento: object) => void)({ currentTarget: tocado });
    },
    tocar: async (nombre: string) => {
      await pantalla.tocar(nombre);
      await new Promise((seguir) => setTimeout(seguir, 80));
    },
  };
}

test("ofrece cada cuenta guardada con su nombre y su correo, la más reciente primero", async () => {
  const { pantalla } = await abrir();
  assert.deepEqual(pantalla.botones(), [
    "Continuar como Lupe", "Quitar Lupe de este dispositivo",
    "Continuar como Tienda Lupe", "Quitar Tienda Lupe de este dispositivo",
  ]);
  const entradas = buscarElementos(pantalla.arbol(), "button").filter(({ props }) => props?.["aria-describedby"]);
  const ids = entradas.map(({ props }) => String(props?.["aria-describedby"]));
  assert.deepEqual(entradas.map((boton, i) => textoDe(buscarPorProp(boton, "id", ids[i])[0]?.children)), ["lupe@example.invalid", "tienda@example.invalid"]);
  // El id de un elemento acaba en Sentry cuando alguien lo toca.
  assert.ok(!ids.some((id) => id.includes(LUPE) || id.includes(TIENDA)), ids.join(" "));
});

test("sin cuentas guardadas no aparece nada", async () => {
  for (const cuenta of [LUPE, TIENDA]) quitarCuenta(cuenta);
  assert.equal((await abrir()).pantalla.arbol(), null);
});

test("al tocar una entra con su sesión guardada y va a donde iba la persona", async () => {
  const { pantalla, tocar, setError } = await abrir({ destino: "/chat/123?a=1" });
  await tocar("Continuar como Tienda Lupe");
  assert.deepEqual(apagados(pantalla), pantalla.botones(), "nada se puede tocar hasta que la pantalla se va");
  assert.deepEqual(pasos, ["olvida los desvíos", "entra refresco-b-nuevo", "navega /chat/123?a=1"]);
  assert.deepEqual(setError.llamadas, [[""]]);
});

test("sin destino, o con uno de otro sitio, va al inicio", async () => {
  for (const destino of [null, "//otro.invalid", "/login"]) {
    pasos = [];
    await (await abrir({ destino })).tocar("Continuar como Lupe");
    assert.equal(pasos.at(-1), "navega /", String(destino));
  }
});

test("si le falta el código de su segundo factor, va a escribirlo y de ahí a donde iba", async () => {
  for (const [aal, fin] of [["aal1", "navega /segundo-factor?next=%2Fchat%2F123"], ["aal2", "navega /chat/123"]] as const) {
    pasos = [];
    llegadas = [];
    await (await abrir({ destino: "/chat/123", aal })).tocar("Continuar como Lupe");
    assert.equal(pasos.at(-1), fin, aal);
    // La primera pantalla es la de destino, no la del código: su «Volver» no regresa al camino de entrar.
    assert.deepEqual(llegadas, ["/chat/123"], aal);
  }
});

test("si no se olvidaron los desvíos, entra cargando la app de nuevo", async () => {
  await (await abrir({ destino: "/perfil", sinAccion: true })).tocar("Continuar como Lupe");
  assert.deepEqual(pasos, ["olvida los desvíos", "entra refresco-a-nuevo", "carga completa /perfil"]);
});

test("si esa sesión ya venció lo dice, deja su correo escrito y la quita de la lista", async () => {
  const { pantalla, tocar, setError, setEmail } = await abrir({ falla: VENCIDA });
  await tocar("Continuar como Lupe");
  assert.deepEqual(setError.llamadas, [[""], ["La sesión de Lupe venció. Vuelve a entrar."]]);
  assert.deepEqual(setEmail.llamadas, [["lupe@example.invalid"]]);
  assert.deepEqual(ofrece(pantalla), ["Continuar como Tienda Lupe"]);
  assert.deepEqual(pasos, ["olvida los desvíos"], "ni entra ni navega");
});

test("sin conexión lo dice, conserva la cuenta y se puede repetir", async () => {
  const { pantalla, tocar, setError, setEmail } = await abrir({ falla: SIN_RED });
  await tocar("Continuar como Lupe");
  assert.deepEqual(setError.llamadas.at(-1), ["Sin conexión. Inténtalo de nuevo."]);
  assert.deepEqual(setEmail.llamadas, []);
  assert.deepEqual(ofrece(pantalla), ["Continuar como Lupe", "Continuar como Tienda Lupe"]);
  await tocar("Continuar como Lupe");
  assert.equal(setError.llamadas.length, 4);
});

test("una cuenta se quita sin entrar en ella, y solo tras confirmarlo", async () => {
  // Lo que cada una dejó a medias en Publicar y al fundar una comunidad.
  const aMedias = [LUPE, TIENDA].flatMap((cuenta) => [`vicino:publicar:${cuenta}`, `vicino:fundar:${cuenta}`]);
  for (const clave of aMedias) ventana.localStorage.setItem(clave, "{}");
  const { pantalla, pedirQuitar, confirmacion } = await abrir();
  pedirQuitar("Lupe");
  assert.equal(confirmacion()?.open, true);
  assert.equal(confirmacion()?.titulo, "¿Quitar Lupe?");
  assert.match(String(confirmacion()?.descripcion), /guardada en este dispositivo/);
  assert.deepEqual(pasos, [], "antes de confirmar no se cierra nada");

  confirmacion()?.onConfirmar();
  await new Promise(setImmediate);
  assert.deepEqual(pasos, ["cierra refresco-a", "aviso: Lupe ya no está en este dispositivo"]);
  assert.deepEqual(ofrece(pantalla), ["Continuar como Tienda Lupe"]);
  assert.deepEqual(aMedias.map((clave) => ventana.localStorage.getItem(clave)), [null, null, "{}", "{}"]);
  assert.equal(confirmacion()?.open, false);
});

test("si no se pudo quitar, lo dice ahí mismo y la cuenta sigue", async () => {
  const { pantalla, pedirQuitar, confirmacion } = await abrir({ noQuita: true });
  pedirQuitar("Lupe");
  confirmacion()?.onConfirmar();
  await new Promise(setImmediate);
  assert.equal(confirmacion()?.open, true);
  assert.equal(textoDe(confirmacion()?.children), "No se pudo quitar la cuenta. Revisa tu conexión e inténtalo de nuevo.");
  assert.deepEqual(pasos, ["cierra refresco-a", "reporta revocar"]);
  assert.deepEqual(ofrece(pantalla), ["Continuar como Lupe", "Continuar como Tienda Lupe"]);
});

test("si su sesión se cerró pero el dispositivo no dejó borrarla de la lista, lo dice, y se puede repetir", async () => {
  const { pantalla, pedirQuitar, confirmacion } = await abrir();
  ventana.localStorage.lleno = true;
  pedirQuitar("Lupe");
  confirmacion()?.onConfirmar();
  await new Promise(setImmediate);
  assert.equal(confirmacion()?.open, true);
  assert.equal(textoDe(confirmacion()?.children), "La sesión de Lupe ya se cerró, pero la cuenta sigue guardada en este dispositivo. Inténtalo de nuevo.");
  assert.deepEqual(pasos, ["cierra refresco-a"], "no se da por quitada");
  assert.deepEqual(ofrece(pantalla), ["Continuar como Lupe", "Continuar como Tienda Lupe"]);

  ventana.localStorage.lleno = false;
  confirmacion()?.onConfirmar();
  await new Promise(setImmediate);
  assert.equal(pasos.at(-1), "aviso: Lupe ya no está en este dispositivo");
  assert.deepEqual(ofrece(pantalla), ["Continuar como Tienda Lupe"]);
});

test("al cerrar la confirmación el foco regresa al botón, o al correo si su fila ya no está", async () => {
  const { pedirQuitar, confirmacion } = await abrir();
  pedirQuitar("Lupe");
  confirmacion()?.restaurarFoco();
  pedirQuitar("Lupe", false);
  confirmacion()?.restaurarFoco();
  assert.deepEqual(pasos, ["foco al botón", "foco a email"]);
});

test("mientras se entra de otra forma, la lista no se puede tocar", async () => {
  const { pantalla } = await abrir({ bloqueado: true });
  assert.equal(pantalla.botones().length, 4);
  assert.deepEqual(apagados(pantalla), pantalla.botones());
});

test("si algo truena al entrar, /login no se queda bloqueado", async () => {
  const { pantalla, tocar } = await abrir({ truena: true });
  await assert.rejects(tocar("Continuar como Lupe"), /inesperado/);
  assert.deepEqual(apagados(pantalla), []);
});

test("mientras entra no se puede tocar otra", async () => {
  const { pantalla, tocar } = await abrir();
  const entrando = tocar("Continuar como Lupe");
  await assert.rejects(pantalla.tocar("Continuar como Tienda Lupe"), /desactivado/);
  await entrando;
  assert.deepEqual(pasos.filter((paso) => paso.startsWith("entra")), ["entra refresco-a-nuevo"]);
});

test("si a los 10 s de entrar la pantalla sigue ahí, se puede volver a tocar", async (t) => {
  const { pantalla } = await abrir();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await pantalla.tocar("Continuar como Lupe");
  t.mock.timers.tick(9_999);
  assert.equal(pasos.at(-1), "navega /");
  assert.deepEqual(apagados(pantalla), pantalla.botones());
  t.mock.timers.tick(1);
  assert.deepEqual(apagados(pantalla), []);
});

interface PropsContinuar {
  destino: string | null;
  entrando: string | null;
  setEntrando: (userId: string | null) => void;
  bloqueado: boolean;
  setError: (mensaje: string) => void;
  setEmail: (correo: string) => void;
}

const SIN_CONFIRMAR = async (): Promise<{ error: string; requiereConfirmacion?: boolean }> => ({ error: "Email not confirmed", requiereConfirmacion: true });

/** El formulario de /login en esa dirección, con lo que le pasa a «Continuar como». */
async function enLogin(consulta: string, { alEnviar = SIN_CONFIRMAR, conProveedor = false } = {}) {
  const pintor = pintorDeCliente();
  const ContinuarComo = () => null;
  let actual = new URL(`https://vicino.invalid/login?${consulta}`);
  const { LoginForm } = await cargarReal<{ LoginForm: () => unknown }>("app/(auth)/login/login-form.tsx", {
    aislarEntrada: { reales: ["@/lib/auth/destino-seguro", "@/lib/cuentas/agregando-cuenta", "@/lib/auth/mensaje-error-login", "@/lib/auth/con-tope"] },
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams(actual.search) },
      "../actions": { signInWithPassword: alEnviar },
      "@/lib/auth/contexto-temporal": {
        useCorreoAuth: () => (pintor.react.useState as (inicial: string) => unknown)(""),
        guardarCorreoAuth: () => undefined, limpiarCorreoAuth: () => undefined, hrefAuth: () => "/",
      },
      "@/hooks/use-entrar-con-proveedor": { useEntrarConProveedor: () => ({ ocupado: conProveedor }) },
      "@/components/cuentas/continuar-como": { ContinuarComo },
    },
    globales: {
      setTimeout, clearTimeout,
      window: { history: { replaceState: (_estado: unknown, _titulo: string, ruta: string) => { actual = new URL(ruta, actual); } } },
    },
  });
  const pantalla = pintor.montar(LoginForm, undefined);
  return {
    pantalla,
    continuar: () => buscarElementos(pantalla.arbol(), ContinuarComo).map(({ props }) => props as unknown as PropsContinuar),
    aviso: () => buscarPorProp(pantalla.arbol(), "role", "alert").map((props) => textoDe(props.children)).join(" "),
    correo: () => buscarPorProp(pantalla.arbol(), "id", "email")[0]?.value,
    enviar: () => (buscarElementos(pantalla.arbol(), "form")[0]?.props?.onSubmit as (evento: object) => Promise<void>)({ preventDefault() {} }),
  };
}

test("está en «Iniciar sesión» con el destino de la dirección, y no al agregar otra cuenta", async () => {
  assert.deepEqual((await enLogin("next=%2Fbuscar")).continuar().map(({ destino }) => destino), ["/buscar"]);
  assert.deepEqual((await enLogin("next=%2Fperfil&agregar=1")).continuar(), []);
});

test("al continuar se quita el aviso que traía la dirección, sin perder a dónde iba la persona", async () => {
  const { continuar, aviso } = await enLogin("error=access_denied&next=%2Fbuscar");
  assert.match(aviso(), /^Cancelaste/);
  continuar()[0]?.setError("");
  assert.equal(aviso(), "");
  assert.equal(continuar()[0]?.destino, "/buscar");
});

test("el correo de una cuenta vencida no se queda con el «Enviar código» de la anterior", async () => {
  const { pantalla, continuar, correo, enviar } = await enLogin("");
  await enviar();
  assert.ok(pantalla.botones().includes("Enviar código de confirmación"));
  continuar()[0]?.setEmail("lupe@example.invalid");
  assert.equal(correo(), "lupe@example.invalid");
  assert.ok(!pantalla.botones().includes("Enviar código de confirmación"));
});

test("mientras entra una cuenta de la lista, no se puede entrar en otra con el formulario ni con un proveedor", async () => {
  let envios = 0;
  const { pantalla, continuar, enviar } = await enLogin("", { alEnviar: () => { envios += 1; return SIN_CONFIRMAR(); } });
  await enviar();
  assert.deepEqual(apagados(pantalla), []);

  continuar()[0]?.setEntrando(LUPE);
  assert.equal(continuar()[0]?.entrando, LUPE);
  assert.deepEqual(apagados(pantalla), ["Enviar código de confirmación", "Iniciar sesión", "Google", "Continuar con Apple"]);
  await enviar();
  assert.equal(envios, 1);

  continuar()[0]?.setEntrando(null);
  assert.deepEqual(apagados(pantalla), []);
});

test("mientras se envía el formulario o se abre un proveedor, la lista espera", async () => {
  let contestar: (respuesta: { error: string }) => void = () => undefined;
  const { continuar, enviar } = await enLogin("", { alEnviar: () => new Promise((listo) => { contestar = listo; }) });
  assert.equal(continuar()[0]?.bloqueado, false);
  const enviando = enviar();
  assert.equal(continuar()[0]?.bloqueado, true);
  contestar({ error: "Invalid login credentials" });
  await enviando;
  assert.equal(continuar()[0]?.bloqueado, false);

  assert.equal((await enLogin("", { conProveedor: true })).continuar()[0]?.bloqueado, true);
});
