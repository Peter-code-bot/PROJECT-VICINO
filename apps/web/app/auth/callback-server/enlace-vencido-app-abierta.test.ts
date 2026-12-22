/**
 * En la app, un enlace vencido puede llegar con la pantalla de recuperar ya
 * abierta: la persona pidio el enlace, la dejo en «revisa tu bandeja» y toco uno
 * viejo. Next conserva el estado cuando solo cambia la consulta, y aqui tambien:
 * la pantalla se monta una vez y la navegacion del oyente le cambia la direccion.
 *
 * El oyente y la pantalla son los archivos REALES. Next, Capacitor, la accion que
 * manda el correo y el cliente de Supabase son dobles.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const SITIO = "https://vicinomarket.com";
const CORREO = "ana@example.invalid";
/** Auth devuelve esta misma direccion para cualquier enlace vencido. */
const VENCIDO = `${SITIO}/auth/callback-server?error=access_denied&error_code=otp_expired&next=${encodeURIComponent("/reset-password?next=%2F")}`;
const CANCELADO = "vicino://auth/callback?error=access_denied";
const RATO = 60_000;

const asentar = () => new Promise((listo) => setImmediate(listo));

interface Evento {
  url: string;
}

/** Un telefono con la app: lo que guarda el WebView sobrevive a una recarga. */
function telefono(sesion: string | null = null) {
  const almacen = new Map<string, string>();
  const sessionStorage = {
    getItem: (clave: string) => almacen.get(clave) ?? null,
    setItem: (clave: string, valor: string) => void almacen.set(clave, valor),
    removeItem: (clave: string) => void almacen.delete(clave),
  };
  const estado = {
    ruta: "/",
    ultimoEnlace: undefined as string | undefined,
    sesionesLeidas: 0,
    canjes: [] as string[],
    alPedir: { success: true } as { success: true } | { error: string },
  };
  const navegaciones: string[] = [];
  const window = {
    location: { origin: SITIO },
    history: { replaceState: (_datos: unknown, _titulo: string, ruta: string) => { estado.ruta = ruta; } },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  let avisar: ((evento: Evento) => void) | undefined;

  return {
    estado,
    navegaciones,

    /** Carga la app: al abrirla o al recargarla. iOS devuelve el ultimo enlace abierto. */
    async cargar({ eco = false } = {}): Promise<void> {
      const pintor = pintorDeCliente();
      const { OAuthUrlListener } = await cargarReal<typeof import("../../../components/auth/oauth-url-listener")>(
        "components/auth/oauth-url-listener.tsx",
        {
          globales: { window, sessionStorage },
          stubs: {
            react: { ...pintor.react, useEffect: (efecto: () => unknown) => void efecto() },
            "next/navigation": {
              useRouter: () => ({
                push: (ruta: string) => { navegaciones.push(ruta); estado.ruta = ruta; },
                replace: (ruta: string) => { estado.ruta = ruta; },
                refresh: () => {},
              }),
            },
            "@capacitor/core": { Capacitor: { isNativePlatform: () => true } },
            "@capacitor/app": {
              App: {
                getLaunchUrl: async () => (estado.ultimoEnlace ? { url: estado.ultimoEnlace } : undefined),
                addListener: async (_nombre: string, alAbrir: (evento: Evento) => void) => {
                  avisar = alAbrir;
                  return { remove: async () => {} };
                },
              },
            },
            "@capacitor/browser": { Browser: { close: async () => {} } },
            "@/lib/supabase/client": {
              createClient: () => ({
                auth: { exchangeCodeForSession: async (code: string) => { estado.canjes.push(code); return { error: null }; } },
              }),
            },
          },
        },
      );
      pintor.montar(OAuthUrlListener, {}).arbol();
      if (eco && estado.ultimoEnlace) avisar?.({ url: estado.ultimoEnlace });
      await asentar();
    },

    /** Toca un enlace con la app ya abierta. */
    async tocarEnlace(url: string): Promise<void> {
      estado.ultimoEnlace = url;
      avisar?.({ url });
      await asentar();
    },

    /** Monta la pantalla de recuperar y la mantiene montada. */
    async abrirRecuperar() {
      const pintor = pintorDeCliente();
      const pendientes: Array<() => void> = [];
      const pedidos: string[] = [];
      const useEffect = (efecto: () => unknown, deps: unknown[]) => {
        const casilla = (pintor.react.useRef as (inicial: unknown) => { current: { deps?: unknown[]; limpiar?: unknown } })({});
        const antes = casilla.current.deps;
        if (antes && deps.every((dep, i) => Object.is(dep, antes[i]))) return;
        casilla.current.deps = deps;
        pendientes.push(() => {
          if (typeof casilla.current.limpiar === "function") casilla.current.limpiar();
          casilla.current.limpiar = efecto();
        });
      };
      const { default: Recuperar } = await cargarReal<typeof import("../../(auth)/forgot-password/page")>(
        "app/(auth)/forgot-password/page.tsx",
        {
          globales: { window, sessionStorage },
          stubs: {
            react: {
              ...pintor.react,
              useEffect,
              Suspense: "suspense",
              useSyncExternalStore: (_oir: unknown, leer: () => string) => leer(),
            },
            "next/link": { default: "a" },
            "next/navigation": { useSearchParams: () => new URL(estado.ruta, SITIO).searchParams },
            "../actions": {
              requestPasswordReset: async (correo: string) => { pedidos.push(correo); return estado.alPedir; },
            },
            "@/lib/supabase/client": {
              createClient: () => ({
                auth: {
                  getSession: async () => {
                    estado.sesionesLeidas += 1;
                    return { data: { session: sesion ? { user: { email: sesion } } : null } };
                  },
                },
              }),
            },
          },
        },
      );
      const [suspense] = buscarElementos(Recuperar(), "suspense");
      const montado = pintor.montar((suspense?.props?.children as { type: () => unknown }).type, {});
      const pintar = async (): Promise<unknown> => {
        montado.arbol();
        while (pendientes.length > 0) {
          for (const efecto of pendientes.splice(0)) efecto();
          await asentar();
          montado.arbol();
        }
        return montado.arbol();
      };
      const campo = (arbol: unknown) => buscarElementos(arbol, "input")[0]?.props;
      return {
        pedidos,
        texto: async () => textoDe(await pintar()),
        correo: async () => campo(await pintar())?.value,
        escribir: (valor: string) => {
          (campo(montado.arbol())?.onChange as (evento: unknown) => void)({ target: { value: valor } });
        },
        async enviar(): Promise<void> {
          const [formulario] = buscarElementos(await pintar(), "form");
          assert.ok(formulario, "hay un formulario que enviar");
          await (formulario.props?.onSubmit as (evento: unknown) => Promise<void>)({ preventDefault: () => {} });
        },
      };
    },
  };
}

test("con la pantalla en «revisa tu bandeja», cada enlace vencido avisa y deja pedir otro", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = telefono();
  app.estado.ruta = "/forgot-password";
  await app.cargar();
  const recuperar = await app.abrirRecuperar();
  recuperar.escribir(CORREO);

  for (const vez of [1, 2, 3]) {
    await recuperar.enviar();
    assert.match(await recuperar.texto(), /Revisa tu bandeja/, `envio ${vez}`);
    assert.doesNotMatch(await recuperar.texto(), /Ese enlace venció/, `envio ${vez}`);

    t.mock.timers.tick(RATO);
    await app.tocarEnlace(VENCIDO);
    assert.match(await recuperar.texto(), /Ese enlace venció o ya se usó/, `enlace vencido ${vez}`);
    assert.doesNotMatch(await recuperar.texto(), /Revisa tu bandeja/, `enlace vencido ${vez}`);
    assert.equal(await recuperar.correo(), CORREO, "el correo sigue puesto: pedir otro es un toque");
  }
  assert.deepEqual(recuperar.pedidos, [CORREO, CORREO, CORREO]);
});

test("quien pidio varios enlaces sabe que solo sirve el ultimo, al pedirlo y al abrir uno viejo", async () => {
  for (const sesion of [undefined, CORREO]) {
    const app = telefono(sesion);
    app.estado.ruta = "/forgot-password";
    await app.cargar();
    const recuperar = await app.abrirRecuperar();
    recuperar.escribir(CORREO);
    await recuperar.enviar();
    assert.match(await recuperar.texto(), /Si pediste varios, solo sirve el más reciente\./);
    await app.tocarEnlace(VENCIDO);
    assert.match(await recuperar.texto(), /Si pediste varios, solo sirve el del correo más reciente\. Si era ese, pide otro/);
  }
});

test("si el segundo envio no sale, dice por que y no «revisa tu bandeja»", async () => {
  const app = telefono();
  app.estado.ruta = "/forgot-password";
  await app.cargar();
  const recuperar = await app.abrirRecuperar();
  recuperar.escribir(CORREO);
  await recuperar.enviar();
  await app.tocarEnlace(VENCIDO);

  app.estado.alPedir = { error: "Demasiados intentos. Espera un momento." };
  await recuperar.enviar();
  assert.match(await recuperar.texto(), /Demasiados intentos/);
  assert.doesNotMatch(await recuperar.texto(), /Revisa tu bandeja/);
  assert.equal(await recuperar.correo(), CORREO);
});

test("si la app se recargo entre medias, el correo que se pidio sigue puesto", async () => {
  const app = telefono();
  app.estado.ruta = "/forgot-password";
  await app.cargar();
  const antes = await app.abrirRecuperar();
  antes.escribir(CORREO);
  await antes.enviar();

  await app.cargar();
  await app.tocarEnlace(VENCIDO);
  assert.equal(await (await app.abrirRecuperar()).correo(), CORREO);
});

for (const [nombre, enlace] of Object.entries({ "vencido": VENCIDO, "de quien cancelo": CANCELADO })) {
  test(`recargar la app no repite un enlace ${nombre} que ya se explico`, async () => {
    const arranque = telefono(CORREO);
    arranque.estado.ultimoEnlace = enlace;
    await arranque.cargar();
    const caliente = telefono(CORREO);
    await caliente.cargar();
    await caliente.tocarEnlace(enlace);

    for (const app of [arranque, caliente]) {
      assert.equal(app.navegaciones.length, 1, "se explica una vez");
      app.estado.ruta = "/chat";
      await app.cargar();
      assert.equal(app.estado.ruta, "/chat", "la recarga la deja donde estaba");
    }
  });
}

test("un codigo se canjea una vez, aunque la app recargue; un enlace nuevo si se atiende", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = telefono();
  await app.cargar();
  await app.tocarEnlace("vicino://auth/callback?code=uno");
  t.mock.timers.tick(RATO);
  await app.tocarEnlace("vicino://auth/callback?code=uno");
  await app.cargar();
  assert.deepEqual(app.estado.canjes, ["uno"]);

  // El sistema cerro la pagina mientras la persona buscaba el correo: el enlace
  // que toca despues solo queda en getLaunchUrl.
  app.estado.ultimoEnlace = "vicino://auth/callback?code=dos";
  await app.cargar();
  assert.deepEqual(app.estado.canjes, ["uno", "dos"]);
});

test("iOS entrega dos veces el enlace del arranque y la app navega una", async () => {
  const app = telefono();
  app.estado.ultimoEnlace = VENCIDO;
  await app.cargar({ eco: true });
  assert.equal(app.navegaciones.length, 1);
});

test("con una sesion abierta avisa de que el enlace pudo ser de otra cuenta", async () => {
  const conSesion = telefono(CORREO);
  conSesion.estado.ruta = "/forgot-password?error=enlace_vencido";
  const recuperar = await conSesion.abrirRecuperar();
  assert.equal(await recuperar.correo(), CORREO);
  assert.match(await recuperar.texto(), /si era de otra cuenta, cambia antes el correo/);

  const sinSesion = telefono();
  sinSesion.estado.ruta = "/forgot-password?error=enlace_vencido";
  assert.match(await (await sinSesion.abrirRecuperar()).texto(), /te llegará a tu correo/);
});

test("la propuesta no pisa lo que la persona ya escribio", async () => {
  const app = telefono(CORREO);
  app.estado.ruta = "/forgot-password?error=enlace_vencido";
  const recuperar = await app.abrirRecuperar();
  recuperar.escribir("otra@example.invalid");
  assert.equal(await recuperar.correo(), "otra@example.invalid");
});

test("sin enlace vencido, la pantalla no consulta la sesion", async () => {
  const app = telefono(CORREO);
  app.estado.ruta = "/forgot-password";
  assert.equal(await (await app.abrirRecuperar()).correo(), "");
  assert.equal(app.estado.sesionesLeidas, 0);
});
