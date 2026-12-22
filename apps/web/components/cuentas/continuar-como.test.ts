/**
 * «Continuar como»: entrar desde /login a una cuenta guardada, sin su contraseña.
 *
 * El cambio de cuenta y la lista guardada son los de verdad. Solo se sustituyen
 * React, Next, la acción de servidor y Supabase.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { buscarCuenta, guardarCuenta, quitarCuenta } from "../../lib/cuentas/boveda";
import { instalarWindowFalso } from "../../lib/cuentas/pruebas-entorno";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const LUPE = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";
const VENCIDA = new AuthApiError("Invalid Refresh Token", 400, "refresh_token_not_found");
const SIN_RED = new AuthRetryableFetchError("Failed to fetch", 0);

interface Opciones {
  destino?: string | null;
  /** Con qué contesta Supabase al probar la sesión guardada; sin esto, sirve. */
  falla?: AuthApiError | AuthRetryableFetchError;
  sinAccion?: boolean;
}

let pasos: string[];
beforeEach(() => {
  pasos = [];
  const ventana = instalarWindowFalso() as unknown as Record<string, unknown>;
  ventana.location = { replace: (ruta: string) => pasos.push(`carga completa ${ruta}`) };
  guardarCuenta({ userId: TIENDA, email: "tienda@example.invalid", nombre: "Tienda Lupe", username: "tiendalupe", foto: null, accessToken: "acceso-b", refreshToken: "refresco-b" }, 50);
  guardarCuenta({ userId: LUPE, email: "lupe@example.invalid", nombre: "Lupe", username: null, foto: null, accessToken: "acceso-a", refreshToken: "refresco-a" }, 100);
});

async function abrir({ destino = null, falla, sinAccion = false }: Opciones = {}) {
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
      return { ok: true, sesion: { access_token: "nuevo", refresh_token: `${tokens.refreshToken}-nuevo`, user: {} } };
    },
    boveda: { guardar: guardarCuenta, quitar: quitarCuenta, buscar: buscarCuenta },
    marcar: () => undefined,
    desmarcar: () => undefined,
    candado: (_id: string, tarea: () => Promise<unknown>) => tarea(),
    reportar: () => undefined,
  };
  const { ContinuarComo } = await cargarReal<{ ContinuarComo: (props: object) => unknown }>("components/cuentas/continuar-como.tsx", {
    stubs: {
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
      "@/lib/cuentas/puertos": { puertoCambioReal: () => puerto },
      "@/components/ui/user-avatar": { UserAvatar: () => null },
    },
  });
  const pantalla = pintor.montar(ContinuarComo, { destino, setError, setEmail });
  return {
    pantalla,
    setError,
    setEmail,
    tocar: async (nombre: string) => {
      await pantalla.tocar(nombre);
      await new Promise((seguir) => setTimeout(seguir, 80));
    },
  };
}

test("ofrece cada cuenta guardada con su nombre y su correo, la más reciente primero", async () => {
  const { pantalla } = await abrir();
  assert.deepEqual(pantalla.botones(), ["Continuar como Lupe", "Continuar como Tienda Lupe"]);
  const correos = buscarElementos(pantalla.arbol(), "button").map((boton) =>
    textoDe(buscarPorProp(boton, "id", String(boton.props?.["aria-describedby"]))[0]?.children));
  assert.deepEqual(correos, ["lupe@example.invalid", "tienda@example.invalid"]);
});

test("sin cuentas guardadas no aparece nada", async () => {
  for (const cuenta of [LUPE, TIENDA]) quitarCuenta(cuenta);
  assert.equal((await abrir()).pantalla.arbol(), null);
});

test("al tocar una entra con su sesión guardada y va a donde iba la persona", async () => {
  const { tocar, setError } = await abrir({ destino: "/chat/123?a=1" });
  await tocar("Continuar como Tienda Lupe");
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

test("si no se olvidaron los desvíos, entra cargando la app de nuevo", async () => {
  await (await abrir({ destino: "/perfil", sinAccion: true })).tocar("Continuar como Lupe");
  assert.deepEqual(pasos, ["olvida los desvíos", "entra refresco-a-nuevo", "carga completa /perfil"]);
});

test("si esa sesión ya venció lo dice, deja su correo escrito y la quita de la lista", async () => {
  const { pantalla, tocar, setError, setEmail } = await abrir({ falla: VENCIDA });
  await tocar("Continuar como Lupe");
  assert.deepEqual(setError.llamadas, [[""], ["La sesión de Lupe venció. Vuelve a entrar."]]);
  assert.deepEqual(setEmail.llamadas, [["lupe@example.invalid"]]);
  assert.deepEqual(pantalla.botones(), ["Continuar como Tienda Lupe"]);
  assert.deepEqual(pasos, ["olvida los desvíos"], "ni entra ni navega");
});

test("sin conexión lo dice, conserva la cuenta y se puede repetir", async () => {
  const { pantalla, tocar, setError, setEmail } = await abrir({ falla: SIN_RED });
  await tocar("Continuar como Lupe");
  assert.deepEqual(setError.llamadas.at(-1), ["Sin conexión. Inténtalo de nuevo."]);
  assert.deepEqual(setEmail.llamadas, []);
  assert.deepEqual(pantalla.botones(), ["Continuar como Lupe", "Continuar como Tienda Lupe"]);
  await tocar("Continuar como Lupe");
  assert.equal(setError.llamadas.length, 4);
});

test("mientras entra no se puede tocar otra", async () => {
  const { pantalla, tocar } = await abrir();
  const entrando = tocar("Continuar como Lupe");
  await assert.rejects(pantalla.tocar("Continuar como Tienda Lupe"), /desactivado/);
  await entrando;
  assert.deepEqual(pasos.filter((paso) => paso.startsWith("entra")), ["entra refresco-a-nuevo"]);
});

interface PropsContinuar {
  destino: string | null;
  setError: (mensaje: string) => void;
  setEmail: (correo: string) => void;
}

/** El formulario de /login en esa dirección, con lo que le pasa a «Continuar como». */
async function enLogin(consulta: string) {
  const pintor = pintorDeCliente();
  const ContinuarComo = () => null;
  let actual = new URL(`https://vicino.invalid/login?${consulta}`);
  const { LoginForm } = await cargarReal<{ LoginForm: () => unknown }>("app/(auth)/login/login-form.tsx", {
    aislarEntrada: { reales: ["@/lib/auth/destino-seguro", "@/lib/cuentas/agregando-cuenta", "@/lib/auth/mensaje-error-login", "@/lib/auth/con-tope"] },
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams(actual.search) },
      "../actions": { signInWithPassword: async () => ({ error: "Email not confirmed", requiereConfirmacion: true }) },
      "@/lib/auth/contexto-temporal": {
        useCorreoAuth: () => (pintor.react.useState as (inicial: string) => unknown)(""),
        guardarCorreoAuth: () => undefined, limpiarCorreoAuth: () => undefined, hrefAuth: () => "/",
      },
      "@/hooks/use-entrar-con-proveedor": { useEntrarConProveedor: () => ({ ocupado: false }) },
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
