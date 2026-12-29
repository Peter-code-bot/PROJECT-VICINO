/**
 * La pantalla del código, fuera de /admin: quien deja de ser admin conserva su
 * factor, y la del panel le contestaba 404. Sin ella no podía entrar, ni
 * quitarlo, ni cambiar su contraseña.
 *
 *   cd apps/web && node --import tsx --test "app/(auth)/segundo-factor/pantalla.test.ts"
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FactorMfa, Fallo } from "../../../lib/admin/segundo-factor";
import { rutaDelCodigo } from "../../../lib/auth/segundo-factor-al-entrar";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const factor = (id: string, status = "verified", created_at = "2026-12-01T10:00:00Z"): FactorMfa => ({ id, factor_type: "totp", status, friendly_name: null, created_at });
const ajuste = () => new Promise((listo) => setImmediate(listo));

// ----------------------------------------------------------------- la página

type Pagina = { default: (props: { searchParams: Promise<{ next?: string }> }) => Promise<unknown> };
type Usuario = { id: string; factors?: FactorMfa[] } | null;

/** Sustituye a la pantalla de cliente: aquí importa si se pinta y con qué. */
function Pantalla() {
  return null;
}

/** Lo que recibe la pantalla, o a dónde manda la página. */
const abrir = async (...a: Parameters<typeof pintarPagina>) => (await pintarPagina(...a))?.props;

/** El cliente no tiene .from(): si mirara roles, lanzaría. */
async function pintarPagina(user: Usuario, { nivel = "aal1", next = "/vender" } = {}) {
  const pagina = await cargarReal<Pagina>("app/(auth)/segundo-factor/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (ruta: string) => { throw new Error(`a ${ruta}`); } },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            getUser: async () => ({ data: { user }, error: user ? null : Object.assign(new Error(), { name: "AuthSessionMissingError" }) }),
            mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: nivel }, error: null }) },
          },
        }),
      },
      "./codigo-de-la-cuenta": { CodigoDeLaCuenta: Pantalla },
    },
  });
  const arbol = await pagina.default({ searchParams: Promise.resolve({ next }) });
  return buscarElementos(arbol, Pantalla)[0];
}

test("cualquier cuenta con factor verificado la ve, sin preguntar si es admin", async () => {
  const viejo = factor("viejo", "verified", "2026-01-01T00:00:00Z");
  const user = { id: "ex-admin", factors: [viejo, factor("a-medias", "unverified"), factor("nuevo")] };
  assert.deepEqual(await abrir(user), { userId: "ex-admin", factores: [factor("nuevo"), viejo], verificada: false, destino: "/vender" });
  assert.equal((await abrir(user, { nivel: "aal2" }))?.verificada, true);
  assert.equal((await abrir(user, { next: "https://otro.example" }))?.destino, "/");
});

test("sin factor verificado no hay pantalla ni forma de configurar uno: sigue a donde iba", async () => {
  await assert.rejects(abrir({ id: "ana" }), /^Error: a \/vender$/);
  await assert.rejects(abrir({ id: "ana", factors: [factor("a-medias", "unverified")] }), /^Error: a \/vender$/);
});

test("sin sesión pide entrar y regresa aquí", async () => {
  await assert.rejects(abrir(null), { message: `a /login?next=${encodeURIComponent(rutaDelCodigo("/vender"))}` });
});

test("al pasar a otra cuenta desde esta misma pantalla, empieza de cero", async () => {
  // Solo cambia la consulta y Next conserva el estado: el código iría contra la app de la cuenta anterior.
  const [ana, tienda] = await Promise.all(["ana", "tienda"].map((id) => pintarPagina({ id, factors: [factor("f1")] })));
  assert.ok(ana?.key);
  assert.notEqual(ana.key, tienda?.key);
});

// ---------------------------------------------------------------- la pantalla

const BUENO = "123456";
const errorAuth = (code: string) => Object.assign(new Error("texto interno"), { name: "AuthApiError", code, status: 422 });

/** Sustituye al formulario: la prueba entrega el código por su `onVerificar`. */
function Formulario() {
  return null;
}

/** Sustituye a «Cerrar sesión»: aquí importa a quién cierra. */
function Salir() {
  return null;
}

interface Config {
  verificada?: boolean;
  factores?: FactorMfa[];
  /** Error de Supabase al verificar o, por factor, al quitarlo. */
  alVerificar?: string;
  alQuitar?: Record<string, string>;
  /** Supabase tarda más que el tope: contesta cuando la prueba quiera. */
  tarda?: Promise<void>;
}

async function montar({ verificada = false, factores = [factor("f1")], alVerificar, alQuitar = {}, tarda }: Config = {}) {
  const llamadas: string[] = [];
  const idas: string[] = [];
  const pintor = pintorDeCliente();
  const auth = {
    refreshSession: async () => { llamadas.push("renovar"); return { data: {}, error: null }; },
    mfa: {
      listFactors: async () => ({ data: { all: factores }, error: null }),
      challengeAndVerify: async ({ factorId, code }: { factorId: string; code: string }) => {
        llamadas.push(`verificar ${factorId}`);
        await tarda;
        const error = alVerificar ?? (code === BUENO ? null : "mfa_verification_failed");
        return { data: null, error: error && errorAuth(error) };
      },
      unenroll: async ({ factorId }: { factorId: string }) => {
        llamadas.push(`quitar ${factorId}`);
        const error = alQuitar[factorId];
        return { data: null, error: error ? errorAuth(error) : null };
      },
    },
  };
  const { CodigoDeLaCuenta } = await cargarReal<typeof import("./codigo-de-la-cuenta")>("app/(auth)/segundo-factor/codigo-de-la-cuenta.tsx", {
    globales: {
      window: { location: { replace: (ruta: string) => idas.push(ruta), reload: () => idas.push("recargar") } },
      // Las esperas (el tope y el compás de la cookie), en un turno.
      setTimeout: (seguir: () => void) => setImmediate(seguir),
      clearTimeout: (espera: NodeJS.Immediate) => clearImmediate(espera),
    },
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => unknown) => void efecto(), useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "@/components/ui/button": { Button: "button", clasesDeBoton: () => "" },
      "@/components/admin/segundo-factor/codigo-de-factor": { CodigoDeFactor: Formulario },
      "../confirmar-cuenta/cerrar-sesion": { CerrarSesion: Salir },
      "@/lib/supabase/client": { createClient: () => ({ auth }) },
      "@/lib/observability/reportar": { reportarMensaje: () => {} },
    },
  });
  const pantalla = pintor.montar(CodigoDeLaCuenta, { userId: "ana", factores, verificada, destino: "/vender" });
  const formulario = () => buscarElementos(pantalla.arbol(), Formulario)[0]?.props;
  return {
    ...pantalla,
    llamadas,
    idas,
    formulario,
    titulo: () => textoDe(buscarElementos(pantalla.arbol(), "h1")),
    escribir: async (codigo: string, factorId = "f1") => {
      const fallo = await (formulario()?.onVerificar as (id: string, codigo: string) => Promise<Fallo | null>)(factorId, codigo);
      await ajuste();
      return fallo?.motivo ?? null;
    },
  };
}

test("hasta que la página arranca no se puede escribir ni elegir: se perdería sin decirlo", async () => {
  const { CodigoDeLaCuenta } = await cargarReal<typeof import("./codigo-de-la-cuenta")>("app/(auth)/segundo-factor/codigo-de-la-cuenta.tsx", {
    stubs: { "../confirmar-cuenta/cerrar-sesion": { CerrarSesion: () => null } },
  });
  // Dos apps, el campo, «Continuar» y «Quitar»; ya verificada, solo «Quitar».
  for (const [verificada, cuantos] of [[false, 5], [true, 1]] as const) {
    const html = renderToStaticMarkup(createElement(CodigoDeLaCuenta, { userId: "ana", factores: [factor("f1"), factor("f2")], verificada, destino: "/vender" }));
    const controles = html.match(/<(?:input|button)\b[^>]*>/g) ?? [];
    assert.equal(controles.length, cuantos, html);
    assert.deepEqual(controles.filter((control) => !control.includes(' disabled=""')), []);
  }
});

test("«Cerrar sesión» cierra la cuenta que enseña la pantalla", async () => {
  assert.equal(buscarElementos((await montar()).arbol(), Salir)[0]?.props?.userId, "ana");
});

test("con el código bueno sigue a donde iba; con uno malo se queda y lo dice", async () => {
  const pantalla = await montar();
  assert.equal(await pantalla.escribir("654321"), "codigo");
  assert.deepEqual(pantalla.idas, []);
  assert.equal(await pantalla.escribir(BUENO), null);
  assert.deepEqual(pantalla.idas, ["/vender"]);
  // Si la sesión se perdió, entrar de nuevo trae de vuelta a esta pantalla.
  assert.equal(pantalla.formulario()?.volverA, rutaDelCodigo("/vender"));
});

test("si Supabase confirma después del tope, sigue sola; si la persona ya está quitándolo, no la saca", async () => {
  for (const cambiaDePaso of [false, true]) {
    let contestar!: () => void;
    const pantalla = await montar({ tarda: new Promise((listo) => { contestar = listo; }) });
    assert.equal(await pantalla.escribir(BUENO), "tope");
    if (cambiaDePaso) await pantalla.tocar("Quitar el segundo factor");
    pantalla.arbol();
    contestar();
    await ajuste();
    await ajuste();
    assert.deepEqual(pantalla.idas, cambiaDePaso ? [] : ["/vender"]);
  }
});

test("si el factor ya no existe, la página vuelve a mirar qué toca", async () => {
  const pantalla = await montar({ alVerificar: "mfa_factor_not_found" });
  assert.equal(await pantalla.escribir(BUENO), null);
  assert.deepEqual(pantalla.idas, ["recargar"]);
});

test("quitarlo pide el código y deja para el final el factor que lo verificó", async () => {
  const pantalla = await montar({ verificada: true, factores: [factor("f1"), factor("f2"), factor("a-medias", "unverified")] });
  assert.match(pantalla.titulo(), /ya está verificada/);
  await pantalla.tocar("Quitar el segundo factor");
  assert.equal(await pantalla.escribir("654321"), "codigo");
  assert.deepEqual(pantalla.llamadas, ["verificar f1"]);
  assert.equal(await pantalla.escribir(BUENO), null);
  assert.deepEqual(pantalla.llamadas.slice(2), ["quitar f2", "quitar a-medias", "quitar f1", "renovar"]);
  assert.match(pantalla.titulo(), /ya no tiene segundo factor/);
  assert.equal(buscarPorProp(pantalla.arbol(), "href", "/vender").length, 1);
  assert.deepEqual(pantalla.idas, []);
});

test("si no se pudo quitar, lo dice y se puede cancelar sin repetir el código", async () => {
  const pantalla = await montar({ alQuitar: { f1: "unexpected_failure" } });
  await pantalla.tocar("Quitar el segundo factor");
  assert.equal(await pantalla.escribir(BUENO), "desconocido");
  assert.doesNotMatch(pantalla.titulo(), /ya no tiene/);
  await pantalla.tocar("Cancelar");
  assert.match(pantalla.titulo(), /ya está verificada/);
});
