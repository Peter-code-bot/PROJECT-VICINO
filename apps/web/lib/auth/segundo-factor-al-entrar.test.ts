/**
 * Quien tiene segundo factor escribe su código al terminar de entrar.
 *
 * Supabase le cierra a los 15 minutos la sesión que no lo ha puesto, y nadie se
 * lo pedía: la persona entraba, y un rato después estaba fuera sin saber por qué.
 *
 * Se recorren las puertas con los archivos REALES: correo y contraseña, el
 * regreso en la web, el regreso en la app y pasar a una cuenta guardada. Para
 * quien no tiene segundo factor no cambia nada: ni la pantalla ni una sola
 * llamada a Supabase.
 *
 *   cd apps/web && node --import tsx --test lib/auth/segundo-factor-al-entrar.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { buscarCuenta, guardarCuenta, quitarCuenta } from "../cuentas/boveda";
import { crearCookiesFalsas, instalarWindowFalso } from "../cuentas/pruebas-entorno";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";
import { requiereSesion } from "./acceso-invitado";
import { exentaDeConfirmacionLegal } from "./confirmacion-legal";
import { destinoTrasElCodigo, faltaElCodigo, rutaDelCodigo } from "./segundo-factor-al-entrar";

const SITIO = "https://vicinomarket.com";
const RESET = "/reset-password?next=%2Fbuscar";

type Factor = { id: string; factor_type: string; status: "verified" | "unverified" };
const factor = (status: Factor["status"]): Factor => ({ id: status, factor_type: "totp", status });

/** Una sesión recién abierta, como la contesta Supabase. */
function sesion(aal: string, factores?: Factor[]) {
  const parte = (valor: object) => Buffer.from(JSON.stringify(valor), "utf8").toString("base64url");
  const vence = Math.floor(Date.now() / 1000) + 900;
  const user = { id: "cuenta-1", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "", ...(factores && { factors: factores }) };
  return {
    access_token: `${parte({ alg: "HS256" })}.${parte({ sub: user.id, aal, exp: vence, amr: [] })}.${parte({ firma: 1 })}`,
    refresh_token: "renovar",
    token_type: "bearer" as const,
    expires_in: 900,
    expires_at: vence,
    user,
  };
}

const CON_FACTOR = sesion("aal1", [factor("verified")]);
const SIN_FACTOR = sesion("aal1");

// ------------------------------------------------------------------ la regla

const CASOS = [
  ["factor verificado y sin código", CON_FACTOR, true],
  ["ya escribió el código", sesion("aal2", [factor("verified")]), false],
  ["factor a medio configurar", sesion("aal1", [factor("unverified")]), false],
  ["sin segundo factor", SIN_FACTOR, false],
] as const;

test("falta el código solo con un factor verificado y la sesión sin subir de nivel", () => {
  for (const [caso, session, esperado] of CASOS) assert.equal(faltaElCodigo({ session }), esperado, caso);
  // Una respuesta sin sesión no puede romper la entrada.
  for (const respuesta of [{ session: null }, {}, null, undefined]) assert.equal(faltaElCodigo(respuesta), false);
});

test("es la misma regla que getAuthenticatorAssuranceLevel, sin volver a preguntar", async () => {
  for (const [caso, session, esperado] of CASOS) {
    const cliente = createClient("https://example.supabase.co", "llave-de-prueba", {
      auth: { autoRefreshToken: false, storageKey: "s", storage: { getItem: () => JSON.stringify(session), setItem: () => {}, removeItem: () => {} } },
      global: { fetch: () => assert.fail("no sale a la red") },
    });
    const { data } = await cliente.auth.mfa.getAuthenticatorAssuranceLevel();
    assert.equal(data?.currentLevel === "aal1" && data.nextLevel === "aal2", esperado, caso);
  }
});

test("la pantalla del código lleva a donde se iba, sin salir de VICINO ni volver a sí misma", () => {
  for (const [next, destino] of [
    ["/buscar?q=mesa", "/buscar?q=mesa"],
    [RESET, RESET],
    [null, "/"],
    ["https://otro.example", "/"],
    ["//otro.example", "/"],
    ["/login?next=/vender", "/"],
    ["/segundo-factor", "/"],
    [rutaDelCodigo("/vender"), "/vender"],
    [rutaDelCodigo(RESET), RESET],
  ] as const) {
    assert.equal(destinoTrasElCodigo(next), destino, String(next));
    assert.equal(rutaDelCodigo(next), `/segundo-factor?next=${encodeURIComponent(destino)}`, String(next));
  }
});

test("la pantalla pide sesión, no la condiciona a los documentos legales y sobrevive a /login", async () => {
  const ruta = rutaDelCodigo(RESET);
  assert.equal(requiereSesion(ruta), true);
  assert.equal(exentaDeConfirmacionLegal(ruta), true);
  const { loginPara } = await import("./acceso-invitado");
  assert.equal(new URL(loginPara(ruta), SITIO).searchParams.get("next"), ruta);
});

// ------------------------------------------------------- correo y contraseña

/** La acción de entrar, y las llamadas que hizo a Supabase. */
async function entrar(session: ReturnType<typeof sesion>) {
  const llamadas: string[] = [];
  const auth = new Proxy({}, {
    get: (_, metodo: string) => async () => {
      llamadas.push(metodo);
      return { data: { session, user: session.user }, error: null };
    },
  });
  const { signInWithPassword } = await cargarReal<Pick<typeof import("../../app/(auth)/actions"), "signInWithPassword">>("app/(auth)/actions.ts", {
    stubs: {
      "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: () => {} },
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "@/lib/supabase/server": { createClient: async () => ({ auth }) },
    },
  });
  return { resultado: await signInWithPassword("ana@example.invalid", "clave-de-prueba"), llamadas };
}

test("al entrar con contraseña, la acción avisa solo si falta el código, y sin otra petición", async () => {
  const con = await entrar(CON_FACTOR);
  assert.deepEqual(con.resultado, { success: true, faltaCodigo: true });
  const sin = await entrar(SIN_FACTOR);
  assert.deepEqual(sin.resultado, { success: true });
  assert.deepEqual([con.llamadas, sin.llamadas], [["signInWithPassword"], ["signInWithPassword"]]);
});

/** Envía el formulario de entrada y dice a dónde navega y qué pantalla anota como la primera. */
async function trasEntrar(respuesta: object, consulta: string): Promise<{ rutas: string[]; llegadas: unknown[] }> {
  const rutas: string[] = [];
  const llegadas: unknown[] = [];
  const pintor = pintorDeCliente();
  const { LoginForm } = await cargarReal<{ LoginForm: () => unknown }>("app/(auth)/login/login-form.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": {
        // Solo `replace`: con `push`, «atrás» regresaría a la pantalla de entrar.
        useRouter: () => ({ replace: (ruta: string) => rutas.push(ruta), refresh: () => {} }),
        useSearchParams: () => new URLSearchParams(consulta),
      },
      "../actions": { signInWithPassword: async () => respuesta },
      "@/hooks/use-entrar-con-proveedor": { useEntrarConProveedor: () => ({ ocupado: false, entrar: () => {} }) },
      "@/lib/auth/contexto-temporal": { useCorreoAuth: () => ["ana@example.invalid", () => {}], limpiarCorreoAuth: () => {}, hrefAuth: (ruta: string) => ruta },
      "@/lib/auth/verificacion-pendiente": { borrarPendiente: () => {} },
      "@/lib/auth/llegada": { anotarLlegada: (destino: unknown) => llegadas.push(destino) },
    },
    aislarEntrada: {
      reales: ["@/lib/auth/con-tope", "@/lib/auth/destino-seguro", "@/lib/auth/mensaje-error-login", "@/lib/auth/segundo-factor-al-entrar", "@/lib/cuentas/agregando-cuenta"],
    },
  });
  const pantalla = pintor.montar(LoginForm, {});
  const [formulario] = buscarElementos(pantalla.arbol(), "form");
  await (formulario?.props?.onSubmit as (evento: object) => Promise<void>)({ preventDefault: () => {} });
  return { rutas, llegadas };
}

test("el formulario lleva al código y conserva el destino; sin segundo factor, directo como siempre", async () => {
  const consulta = `next=${encodeURIComponent("/buscar?q=mesa")}`;
  // La primera pantalla es la de destino, no la del código: su «Volver» no regresa al camino de entrar.
  const llegadas = ["/buscar?q=mesa"];
  assert.deepEqual(await trasEntrar({ success: true, faltaCodigo: true }, consulta), { rutas: [rutaDelCodigo("/buscar?q=mesa")], llegadas });
  assert.deepEqual(await trasEntrar({ success: true }, consulta), { rutas: ["/buscar?q=mesa"], llegadas });
});

// ---------------------------------------------- Google, Apple y los correos

const LEGAL = {
  confirmed: true,
  documents: ["terminos", "aviso"].map((documento) => ({ documento, version: "1", confirmada: true })),
};

/** El regreso en la web: a dónde manda y qué le preguntó a Supabase. */
async function enLaWeb(session: ReturnType<typeof sesion>, next: string) {
  const llamadas: string[] = [];
  const { GET } = await cargarReal<typeof import("../../app/auth/callback-server/route")>("app/auth/callback-server/route.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            exchangeCodeForSession: async () => {
              llamadas.push("canje");
              return { data: { session, user: session.user }, error: null };
            },
          },
          rpc: async (nombre: string) => {
            llamadas.push(nombre);
            return { data: LEGAL, error: null };
          },
        }),
      },
    },
  });
  const respuesta = await GET(new Request(`${SITIO}/auth/callback-server?code=uno&next=${encodeURIComponent(next)}`));
  assert.equal(respuesta.status, 303);
  const destino = new URL(respuesta.headers.get("location") ?? "");
  return { destino: destino.pathname + destino.search, llamadas };
}

test("en la web, Google, Apple y el correo de la contraseña pasan por el código si hace falta", async () => {
  for (const next of ["/vender", RESET]) {
    assert.deepEqual(await enLaWeb(CON_FACTOR, next), { destino: rutaDelCodigo(next), llamadas: ["canje"] });
  }
  assert.deepEqual(await enLaWeb(SIN_FACTOR, "/vender"), { destino: "/vender", llamadas: ["canje", "estado_confirmacion_legal"] });
  assert.deepEqual(await enLaWeb(SIN_FACTOR, RESET), { destino: RESET, llamadas: ["canje"] });
});

/** El mismo regreso en la app instalada: a dónde navega y qué le preguntó a Supabase. */
async function enLaApp(session: ReturnType<typeof sesion>, next: string) {
  const rutas: string[] = [];
  const llamadas: string[] = [];
  const pintor = pintorDeCliente();
  const { OAuthUrlListener } = await cargarReal<typeof import("../../components/auth/oauth-url-listener")>("components/auth/oauth-url-listener.tsx", {
    globales: { setTimeout: (seguir: () => void) => setImmediate(seguir) },
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => unknown) => void efecto() },
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => rutas.push(ruta), replace: (ruta: string) => rutas.push(ruta), refresh: () => {} }) },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => true } },
      "@capacitor/app": {
        App: {
          getLaunchUrl: async () => ({ url: `${SITIO}/auth/callback-server?code=uno&next=${encodeURIComponent(next)}` }),
          addListener: async () => ({ remove: async () => {} }),
        },
      },
      "@capacitor/browser": { Browser: { close: async () => {} } },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: new Proxy({}, {
            get: (_, metodo: string) => async () => {
              llamadas.push(metodo);
              return { data: { session, user: session.user }, error: null };
            },
          }),
        }),
      },
    },
  });
  pintor.montar(OAuthUrlListener, {}).arbol();
  for (let vuelta = 0; vuelta < 40 && rutas.length === 0; vuelta += 1) await new Promise((listo) => setImmediate(listo));
  return { rutas, llamadas };
}

test("en la app, el mismo regreso pasa por el código si hace falta", async () => {
  for (const next of ["/vender", RESET]) {
    assert.deepEqual(await enLaApp(CON_FACTOR, next), { rutas: [rutaDelCodigo(next)], llamadas: ["exchangeCodeForSession"] });
  }
  assert.deepEqual(await enLaApp(SIN_FACTOR, "/vender"), { rutas: ["/confirmar-cuenta?next=%2Fvender"], llamadas: ["exchangeCodeForSession"] });
  assert.deepEqual(await enLaApp(SIN_FACTOR, RESET), { rutas: [RESET], llamadas: ["exchangeCodeForSession"] });
});

// ------------------------------------------------------- regresar a /login

/** Con la sesión abierta, el botón de atrás regresa a /login: a dónde manda el proxy y qué leyó de más. */
async function regresaAlLogin(session: ReturnType<typeof sesion>, next: string) {
  const lecturas: string[] = [];
  const { updateSession } = await cargarReal<typeof import("../supabase/middleware")>("lib/supabase/middleware.ts", {
    stubs: {
      "@supabase/ssr": {
        createServerClient: () => ({
          auth: {
            getUser: async () => ({ data: { user: session.user }, error: null }),
            getSession: async () => {
              lecturas.push("getSession");
              return { data: { session }, error: null };
            },
          },
          rpc: async () => ({ data: LEGAL, error: null }),
        }),
      },
      "./fetch-con-limite": { fetchConLimite: () => () => assert.fail("no sale a la red") },
      "../actividad/marcar-visto": { marcarVistoHoy: () => {} },
    },
  });
  const respuesta = await updateSession(new NextRequest(`${SITIO}/login?next=${encodeURIComponent(next)}`));
  const destino = new URL(respuesta.headers.get("location") ?? "");
  return { destino: destino.pathname + destino.search, lecturas };
}

test("regresar a /login no se salta el código; sin segundo factor no se lee nada de más", async () => {
  assert.deepEqual(await regresaAlLogin(CON_FACTOR, "/vender"), { destino: rutaDelCodigo("/vender"), lecturas: ["getSession"] });
  assert.equal((await regresaAlLogin(sesion("aal2", [factor("verified")]), "/vender")).destino, "/vender");
  assert.deepEqual(await regresaAlLogin(SIN_FACTOR, "/vender"), { destino: "/vender", lecturas: [] });
});

// ---------------------------------------------- pasar a una cuenta guardada

const ANA = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";

/** Las pantallas que pasan a otra cuenta guardada, sin contraseña, y a dónde llevan. */
const PASOS_A_OTRA = [
  {
    archivo: "components/cuentas/hoja-cuentas.tsx",
    componente: "HojaCuentas",
    props: { open: true, userId: ANA, onClose: () => {}, onNavegar: () => {} },
    boton: "Cambiar a Tienda",
    destino: "/perfil",
  },
  {
    archivo: "components/chat/hoja-cambiar-para-actuar.tsx",
    componente: "HojaCambiarParaActuar",
    props: { open: true, onClose: () => {}, cuenta: { userId: TIENDA, nombre: "Tienda" }, chatId: "chat-1" },
    boton: "Cambiar a Tienda",
    destino: "/chat/chat-1",
  },
  {
    archivo: "app/(auth)/confirmar-cuenta/cerrar-sesion.tsx",
    componente: "CerrarSesion",
    props: { userId: ANA },
    boton: "Cerrar sesión",
    destino: "/perfil",
  },
] as const;

/** Con el cambio de cuenta y la lista guardada REALES: por dónde sale y qué le pidió a Supabase. */
async function pasarALaTienda(paso: (typeof PASOS_A_OTRA)[number], session: ReturnType<typeof sesion>, sinAccion = false) {
  const salidas: string[] = [];
  const llamadas: string[] = [];
  const ventana = instalarWindowFalso() as unknown as Record<string, unknown>;
  ventana.location = { replace: (ruta: string) => salidas.push(`carga completa ${ruta}`) };
  for (const [userId, nombre] of [[TIENDA, "Tienda"], [ANA, "Ana"]] as const) {
    guardarCuenta({ userId, nombre, email: `${nombre}@example.invalid`, username: null, foto: null, accessToken: `acceso-${nombre}`, refreshToken: `renovar-${nombre}` });
  }
  const deAna = { ...SIN_FACTOR, user: { ...SIN_FACTOR.user, id: ANA } };
  const anotar = <T,>(nombre: string, respuesta: T) => async () => {
    llamadas.push(nombre);
    return respuesta;
  };
  const puerto = {
    principal: {
      getSession: anotar("getSession", { data: { session: deAna }, error: null }),
      refreshSession: () => assert.fail("a la sesión de Ana le queda tiempo"),
      setSession: anotar("setSession", { data: { session }, error: null }),
    },
    probar: anotar("probar", { ok: true, sesion: session }),
    soltarTokenPush: async () => {},
    boveda: { guardar: guardarCuenta, quitar: quitarCuenta, buscar: buscarCuenta },
    marcar: () => {},
    desmarcar: () => {},
    candado: (_cuenta: string, tarea: () => Promise<unknown>) => tarea(),
    reportar: (etapa: string) => assert.fail(`no se esperaba un reporte: ${etapa}`),
  };
  const pintor = pintorDeCliente();
  const cargado = await cargarReal<Record<string, (props: object) => unknown>>(paso.archivo, {
    globales: { document: crearCookiesFalsas("sb-prueba-auth-token=x") },
    stubs: {
      react: {
        ...pintor.react,
        useCallback: (funcion: unknown) => funcion,
        useMemo: (calcular: () => unknown) => calcular(),
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      sonner: { toast: { error: (mensaje: string) => assert.fail(mensaje) } },
      "lucide-react": { Check: "i", Loader2: "i", Plus: "i" },
      "next/link": { default: "a" },
      "next/navigation": {
        useRouter: () => ({
          push: (ruta: string) => salidas.push(`push ${ruta}`),
          replace: (ruta: string) => salidas.push(`replace ${ruta}`),
          refresh: () => salidas.push("refresh"),
        }),
      },
      "./acciones": { olvidarDesvios: async () => { if (sinAccion) throw new TypeError("Failed to fetch"); } },
      "@/components/product/bottom-sheet": { BottomSheet: "section" },
      "@/components/ui/badge": { Badge: "span" },
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/user-avatar": { UserAvatar: "span" },
      "@/hooks/use-no-leidos-cuentas": { useNoLeidosPorCuenta: () => ({ porCuenta: new Map() }) },
      "@/lib/chat/pista-de-cuenta": { borrarPista: () => {}, borrarPistasDeCuenta: () => {} },
      "@/lib/cuentas/puertos": { puertoCambioReal: () => puerto, reportarCuentas: () => {}, revocarCuentaGuardada: async () => ({ ok: true }) },
      "@/lib/observability/reportar": { reportarError: () => {} },
      "@/lib/push/registro": { pedirRegistroPush: () => {} },
      "@/lib/supabase/client": {
        createClient: () => ({ auth: { getSession: puerto.principal.getSession, signOut: async () => ({ error: null }) } }),
      },
    },
  });
  const pantalla = pintor.montar(cargado[paso.componente]!, paso.props);
  await pantalla.tocar(paso.boton);
  await new Promise((seguir) => setTimeout(seguir, 80));
  return { salidas, llamadas };
}

test("pasar a una cuenta guardada también pide su código si le falta; sin segundo factor, igual que siempre", async () => {
  for (const paso of PASOS_A_OTRA) {
    const con = await pasarALaTienda(paso, CON_FACTOR);
    assert.deepEqual(con.salidas, ["refresh", `replace ${rutaDelCodigo(paso.destino)}`], paso.componente);
    const sin = await pasarALaTienda(paso, SIN_FACTOR);
    assert.deepEqual(sin.salidas, ["refresh", `replace ${paso.destino}`], paso.componente);
    assert.deepEqual(con.llamadas, sin.llamadas, `${paso.componente}: las mismas llamadas`);
    assert.deepEqual((await pasarALaTienda(paso, sesion("aal2", [factor("verified")]))).salidas, sin.salidas, `${paso.componente}: ya lo escribió`);
  }
});

test("si al salir hay que cargar la app de nuevo, la otra cuenta también pasa por su código", async () => {
  const salir = PASOS_A_OTRA[2];
  assert.deepEqual((await pasarALaTienda(salir, CON_FACTOR, true)).salidas, [`carga completa ${rutaDelCodigo("/perfil")}`]);
  assert.deepEqual((await pasarALaTienda(salir, SIN_FACTOR, true)).salidas, ["carga completa /perfil"]);
});
