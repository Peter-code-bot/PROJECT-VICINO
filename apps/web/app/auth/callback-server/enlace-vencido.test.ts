/**
 * Un enlace del correo que vencio o ya se uso se explica como lo que es, en la
 * web y en la app, y deja pedir otro.
 *
 * Se sigue el camino entero con los archivos REALES: la ruta de regreso (o el
 * oyente de la app), el proxy de sesion, que decide si la persona llega a esa
 * pantalla, y la pantalla. Solo se sustituyen Next, Capacitor y el cliente de
 * Supabase.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

const SITIO = "https://vicinomarket.com";
const CORREO = "ana@example.invalid";

/** Lo que Supabase Auth agrega a la direccion, tal como lo escribe. */
const VENCIDO = "error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired";
/** Cada proveedor dice con su palabra que la persona cancelo, y Supabase la pasa tal cual. */
const CANCELADO = {
  Google: "error=access_denied&error_description=The+user+denied+access",
  Apple: "error=user_cancelled_authorize",
};
const RECUPERAR = `next=${encodeURIComponent(`/reset-password?next=${encodeURIComponent("/buscar?q=mesa")}`)}`;

type ErrorDeCanje = { code: string; message: string } | null;

/** Abre el regreso en el navegador y devuelve a donde lo manda la ruta. */
async function enLaWeb(consulta: string, canje: ErrorDeCanje = null): Promise<string> {
  const { GET } = await cargarReal<typeof import("./route")>("app/auth/callback-server/route.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({ auth: { exchangeCodeForSession: async () => ({ error: canje }) } }),
      },
    },
  });
  const respuesta = await GET(new Request(`${SITIO}/auth/callback-server?${consulta}`));
  assert.equal(respuesta.status, 303);
  assert.equal(respuesta.headers.get("cache-control"), "private, no-store");
  const destino = new URL(respuesta.headers.get("location") ?? "");
  assert.equal(destino.origin, SITIO);
  return destino.pathname + destino.search;
}

/** Abre ese mismo regreso en la app instalada y devuelve a donde navega. */
async function enLaApp(
  consulta: string,
  canje: ErrorDeCanje = null,
  base = `${SITIO}/auth/callback-server`,
): Promise<string> {
  const rutas: string[] = [];
  const pintor = pintorDeCliente();
  const { OAuthUrlListener } = await cargarReal<typeof import("../../../components/auth/oauth-url-listener")>(
    "components/auth/oauth-url-listener.tsx",
    {
      stubs: {
        react: { ...pintor.react, useEffect: (efecto: () => unknown) => void efecto() },
        "next/navigation": { useRouter: () => ({ push: (ruta: string) => rutas.push(ruta) }) },
        "@capacitor/core": { Capacitor: { isNativePlatform: () => true } },
        "@capacitor/app": {
          App: {
            getLaunchUrl: async () => ({ url: `${base}?${consulta}#${consulta}&sb=` }),
            addListener: async () => ({ remove: async () => {} }),
          },
        },
        "@capacitor/browser": { Browser: { close: async () => {} } },
        "@/lib/supabase/client": {
          createClient: () => ({ auth: { exchangeCodeForSession: async () => ({ error: canje }) } }),
        },
      },
    },
  );
  pintor.montar(OAuthUrlListener, {}).arbol();
  for (let vuelta = 0; vuelta < 20 && rutas.length === 0; vuelta += 1) {
    await new Promise((listo) => setImmediate(listo));
  }
  assert.equal(rutas.length, 1, "la app navega una vez");
  return rutas[0] ?? "";
}

/** El proxy: a donde echa a la persona, o null si la deja llegar. */
async function saltoDelProxy(ruta: string, conSesion: boolean): Promise<string | null> {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-de-prueba";
  const user = { id: "00000000-0000-4000-8000-00000000000a", email: CORREO };
  const { updateSession } = await cargarReal<typeof import("../../../lib/supabase/middleware")>(
    "lib/supabase/middleware.ts",
    {
      stubs: {
        "@supabase/ssr": {
          createServerClient: () => ({
            auth: {
              getUser: async () =>
                conSesion
                  ? { data: { user }, error: null }
                  : { data: { user: null }, error: { name: "AuthSessionMissingError", status: 400 } },
            },
            rpc: async () => ({ data: null, error: { message: "aqui no se consulta" } }),
          }),
        },
        "../actividad/marcar-visto": { marcarVistoHoy: () => {} },
      },
    },
  );
  return (await updateSession(new NextRequest(`${SITIO}${ruta}`))).headers.get("location");
}

const reales = [
  "react",
  "lucide-react",
  "@/hooks/use-entrar-con-proveedor",
  "@/lib/auth/contexto-temporal",
  "@/lib/auth/destino-seguro",
  "@/lib/auth/mensaje-error-login",
  "@/lib/cuentas/agregando-cuenta",
];
const enlace = { default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as string) };

/** El HTML de la pantalla de esa ruta, con lo que traiga su direccion. */
async function pantalla(ruta: string): Promise<string> {
  const { pathname, searchParams } = new URL(ruta, SITIO);
  const stubs = {
    "next/link": enlace,
    "next/navigation": { useRouter: () => ({}), useSearchParams: () => searchParams },
  };
  if (pathname === "/login") {
    const { LoginForm } = await cargarReal<typeof import("../../(auth)/login/login-form")>(
      "app/(auth)/login/login-form.tsx",
      { stubs, aislarEntrada: { reales } },
    );
    return renderToStaticMarkup(createElement(LoginForm));
  }
  assert.equal(pathname, "/forgot-password");
  const { default: Recuperar } = await cargarReal<typeof import("../../(auth)/forgot-password/page")>(
    "app/(auth)/forgot-password/page.tsx",
    { stubs, aislarEntrada: { reales } },
  );
  return renderToStaticMarkup(createElement(Recuperar));
}

for (const [lugar, abrir] of Object.entries({ "en la web": enLaWeb, "en la app": enLaApp })) {
  for (const conSesion of [false, true]) {
    test(`${lugar}, recuperacion vencida ${conSesion ? "con" : "sin"} sesion: lo dice y deja pedir otra ahi mismo`, async () => {
      const ruta = await abrir(`${VENCIDO}&${RECUPERAR}`);
      assert.equal(await saltoDelProxy(ruta, conSesion), null, "la persona llega a la pantalla que lo explica");
      const html = await pantalla(ruta);
      assert.match(html, /Ese enlace venció o ya se usó/);
      assert.match(html, /Enviar enlace de recuperación/);
      assert.doesNotMatch(html, /Cancelaste|No pudimos completar/);
      assert.equal(new URL(ruta, SITIO).searchParams.get("next"), "/buscar?q=mesa");
    });
  }

  test(`${lugar}, abrio el correo pero tardo en terminar: tambien es un enlace vencido`, async () => {
    const canje = { code: "flow_state_expired", message: "invalid flow state, flow state has expired" };
    const html = await pantalla(await abrir(`code=sintetico&${RECUPERAR}`, canje));
    assert.match(html, /Ese enlace venció o ya se usó/);
    assert.match(html, /Enviar enlace de recuperación/);
  });

  test(`${lugar}, un enlace vencido que no era para la contraseña lo dice al iniciar sesion`, async () => {
    const ruta = await abrir(`${VENCIDO}&next=%2Fbuscar%3Fq%3Dmesa`);
    assert.equal(ruta, "/login?error=enlace_vencido&next=%2Fbuscar%3Fq%3Dmesa");
    const html = await pantalla(ruta);
    assert.match(html, /Ese enlace venció o ya se usó/);
    assert.doesNotMatch(html, /Cancelaste/);
  });

  test(`${lugar}, otro error con codigo ni cancelo nadie ni es un enlace vencido`, async () => {
    const ruta = await abrir("error=access_denied&error_code=user_banned&error_description=User+is+banned");
    assert.equal(ruta, "/login?error=auth_callback_failed&next=%2F");
  });

  test(`${lugar}, lo que venga en la direccion no se pinta`, async () => {
    const trampa = "Llama+al+555-0100+para+recuperar+tu+cuenta";
    const html = await pantalla(
      await abrir(`error=${trampa}&error_code=otp_expired&error_description=${trampa}&${RECUPERAR}`),
    );
    assert.doesNotMatch(html, /555-0100/);
  });
}

for (const [proveedor, cancelado] of Object.entries(CANCELADO)) {
  test(`en la app, quien cancelo con ${proveedor} lee que cancelo`, async () => {
    const ruta = await enLaApp(cancelado, null, "vicino://auth/callback");
    assert.equal(ruta, "/login?error=access_denied&next=%2F");
    assert.match(await pantalla(ruta), /Cancelaste el inicio de sesión/);
  });

  test(`en la web, quien cancelo con ${proveedor} lee que cancelo`, async () => {
    const ruta = await enLaWeb(`${cancelado}&next=%2Fbuscar%3Fq%3Dmesa`);
    assert.equal(ruta, "/login?error=access_denied&next=%2Fbuscar%3Fq%3Dmesa");
    assert.match(await pantalla(ruta), /Cancelaste el inicio de sesión/);
  });
}

test("en la web, otro motivo sin codigo no viaja a la pantalla, y un canje que falla no dice que cancelo", async () => {
  assert.equal(await enLaWeb("error=Llama+al+555-0100"), "/login?error=auth_callback_failed&next=%2F");
  assert.equal(await enLaWeb(""), "/login?error=auth_callback_failed&next=%2F");
  const canje = { code: "", message: "fetch failed" };
  assert.equal(await enLaWeb(`code=sintetico&${CANCELADO.Google}`, canje), "/login?error=auth_callback_failed&next=%2F");
});

/** El enlace del correo abierto en otro aparato: quien no tiene a la mano el primero sigue desde este. */
test("en otro aparato, el enlace para la contraseña deja pedir otro y los demas dejan entrar", async () => {
  const { GET } = await cargarReal<typeof import("./route")>("app/auth/callback-server/route.ts", {
    stubs: { "@/lib/supabase/server": { createClient: async () => ({ auth: { exchangeCodeForSession: async () => ({ error: { code: "", message: "PKCE code verifier not found in storage." } }) } }) } },
  });
  for (const [regreso, dice, boton, ruta] of [
    [RECUPERAR, "Si no puedes, pide otro desde aquí.", "Pedir otro enlace", "/forgot-password?next=%2Fbuscar%3Fq%3Dmesa"],
    ["next=%2Fbuscar%3Fq%3Dmesa", "Si no puedes, entra desde aquí.", "Entrar aquí", "/login?next=%2Fbuscar%3Fq%3Dmesa"],
    ["next=%2F%2Fotro.example", "Si no puedes, entra desde aquí.", "Entrar aquí", "/login?next=%2F"],
  ] as const) {
    const respuesta = await GET(new Request(`${SITIO}/auth/callback-server?code=sintetico&${regreso}`));
    const html = await respuesta.text();
    assert.ok(html.includes(dice), html);
    assert.ok(html.includes(`<a href="${ruta}" class="secondary">${boton}</a>`), html);
    assert.equal(await saltoDelProxy(ruta, false), null, "se abre sin sesion");
  }
});

test("un inicio con Google que caduco no habla de enlaces", async () => {
  const canje = { code: "flow_state_expired", message: "invalid flow state, flow state has expired" };
  const ruta = await enLaApp("code=sintetico", canje, "vicino://auth/callback");
  assert.equal(ruta, "/login?error=auth_callback_failed&next=%2F");
});

test("recuperar contraseña solo avisa con el motivo de la lista", async () => {
  for (const consulta of ["", "?error=access_denied", "?error=Tu+cuenta+fue+robada"]) {
    assert.doesNotMatch(await pantalla(`/forgot-password${consulta}`), /venció|robada|Cancelaste/);
  }
});

/** La pantalla de recuperar con la sesion abierta en el telefono, ya con sus efectos. */
async function correoPropuesto(ruta: string, session: { user: { email: string } } | null): Promise<unknown> {
  const efectos: Array<() => unknown> = [];
  const pintor = pintorDeCliente();
  const { default: Recuperar } = await cargarReal<typeof import("../../(auth)/forgot-password/page")>(
    "app/(auth)/forgot-password/page.tsx",
    {
      stubs: {
        react: {
          ...pintor.react,
          Suspense: "suspense",
          useEffect: (efecto: () => unknown) => void efectos.push(efecto),
          useSyncExternalStore: (_oir: unknown, _leer: unknown, alInicio: () => string) => alInicio(),
        },
        "next/link": enlace,
        "next/navigation": { useSearchParams: () => new URL(ruta, SITIO).searchParams },
        "@/lib/supabase/client": { createClient: () => ({ auth: { getSession: async () => ({ data: { session } }) } }) },
      },
      aislarEntrada: { reales },
    },
  );
  const [suspense] = buscarElementos(Recuperar(), "suspense");
  const formulario = suspense?.props?.children as { type: () => unknown };
  const montado = pintor.montar(formulario.type, {});
  montado.arbol();
  for (const efecto of efectos.splice(0)) efecto();
  await new Promise((listo) => setImmediate(listo));
  return buscarElementos(montado.arbol(), "input")[0]?.props?.value;
}

test("con la sesion abierta propone su correo: pedir otro enlace es un toque", async () => {
  const ruta = await enLaApp(`${VENCIDO}&${RECUPERAR}`);
  assert.equal(await correoPropuesto(ruta, { user: { email: CORREO } }), CORREO);
  assert.equal(await correoPropuesto(ruta, null), "");
});
