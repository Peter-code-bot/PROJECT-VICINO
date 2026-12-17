/**
 * Los cables de puertos.ts, con el archivo real cargado con cargarReal (como
 * cierre.sentry.test.ts carga hooks/use-logout.ts): solo se sustituyen las
 * fronteras (Sentry, Supabase, el registro de clientes, la boveda).
 *
 *   - el registro de clientes por cuenta recibe la boveda de verdad
 *     (bovedaDelRegistro), no otra: es la que lee localStorage y la que suelta
 *     el cliente de una cuenta que sale. Un cable cruzado aqui no lo ve ninguna
 *     otra prueba;
 *   - el aviso del respaldo del candado va con el paso de su causa.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

const BOVEDA_DEL_REGISTRO = { suscribir: () => () => {}, cuentas: () => new Set<string>() };

interface Puertos {
  reportarCuentas: (paso: string, error: unknown, nivel?: "warning" | "error") => void;
  conCandadoDeCuenta: <T>(userId: string, tarea: () => Promise<T>, opciones?: { esperaMaxMs?: number }) => Promise<T>;
}

async function cargar(globales: Record<string, unknown> = {}, sentryDado?: ReturnType<typeof sentryEspia>) {
  // getClient: reportarError (lib/observability/reportar) solo usa @sentry/nextjs si tiene cliente.
  const sentry = sentryDado ?? { ...sentryEspia(), getClient: () => ({}) };
  const registros: unknown[][] = [];
  const modulo = await cargarReal<Puertos>("lib/cuentas/puertos.ts", {
    globales,
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/chat/bandeja-unificada": { bandejaUnificadaActiva: () => true },
      "@/lib/chat/pista-de-cuenta": { borrarPistasDeCuenta() {} },
      "@/lib/supabase/client": { createClient: () => ({}) },
      "@/lib/supabase/fetch-con-limite": { fetchConLimite: () => fetch },
      "@/lib/auth/con-tope": { conTope: async (promesa: Promise<unknown>) => promesa },
      "./cliente-de-cuenta": {
        crearClienteDeCuenta: () => ({}),
        crearRegistroDeClientes: (...argumentos: unknown[]) => {
          registros.push(argumentos);
          return { cliente: () => ({}), soltar() {} };
        },
      },
      "./boveda": {
        bovedaDelRegistro: BOVEDA_DEL_REGISTRO,
        actualizarTokens() {},
        buscarCuenta: () => null,
        guardarCuenta() {},
        quitarCuenta() {},
      },
      "./cambio-en-curso": {
        desmarcarCambioEnCurso() {},
        hayCambioEnCursoEnAlgunaPestana: () => false,
        marcarCambioEnCurso() {},
      },
    },
  });
  return { modulo, sentry, registros };
}

test("el registro de clientes por cuenta recibe bovedaDelRegistro como su boveda", async () => {
  const { registros } = await cargar();
  assert.equal(registros.length, 1, "se crea un solo registro al cargar");
  const [, interruptor, boveda] = registros[0]!;
  assert.equal(typeof interruptor, "function");
  // La misma boveda que exporta boveda.ts, no un objeto parecido.
  assert.equal(boveda, BOVEDA_DEL_REGISTRO);
});

function pasosDe(sentry: ReturnType<typeof sentryEspia>): string[] {
  return sentry.captureException.llamadas.map(([, opciones]) => String((opciones as { tags: { paso: string } }).tags.paso));
}

test("el aviso del respaldo del candado lleva el paso de su causa, una vez por causa y sin ids", async () => {
  // Sin navigator.locks (iOS 15.0 a 15.3).
  {
    const { modulo, sentry } = await cargar({ navigator: {} });
    await modulo.conCandadoDeCuenta("u1", async () => undefined);
    await modulo.conCandadoDeCuenta("u2", async () => undefined);
    assert.deepEqual(pasosDe(sentry), ["candado_sin_locks"]);
  }
  // navigator.locks existe y rechaza antes de correr la tarea.
  {
    const rechaza = { request: () => Promise.reject(new DOMException("documento inactivo", "InvalidStateError")) };
    const { modulo, sentry } = await cargar({ navigator: { locks: rechaza } });
    await modulo.conCandadoDeCuenta("00000000-0000-4000-8000-00000000000b", async () => undefined);
    await modulo.conCandadoDeCuenta("00000000-0000-4000-8000-00000000000c", async () => undefined, { esperaMaxMs: 1_000 });
    assert.deepEqual(pasosDe(sentry), ["candado_rechazo"]);
    const [error, opciones] = sentry.captureException.llamadas[0]!;
    assert.equal((error as Error).message, "navigator.locks rechazo la peticion");
    assert.deepEqual(opciones, { level: "warning", tags: { modulo: "cuentas", paso: "candado_rechazo" }, contexts: { auth: { status: null } } });
    assert.ok(!JSON.stringify(sentry.captureException.llamadas).includes("00000000-0000"), "ningun id en el aviso");
  }
});

test("un Sentry que lanza no cambia lo que recibe quien llama: reportar nunca rompe el candado", async () => {
  const roto = {
    captureException: () => {
      throw new Error("el SDK fallo");
    },
    captureMessage: () => {
      throw new Error("el SDK fallo");
    },
    getClient: () => ({}),
  } as unknown as ReturnType<typeof sentryEspia>;
  const { modulo } = await cargar({ navigator: {} }, roto);
  // El respaldo avisa a Sentry (que lanza) y la tarea corre y devuelve lo de siempre.
  assert.equal(await modulo.conCandadoDeCuenta("u1", async () => "listo"), "listo");
  assert.doesNotThrow(() => modulo.reportarCuentas("paso", new Error("x")));
  assert.doesNotThrow(() => modulo.reportarCuentas("paso", { status: 500 }, "warning"));
  // Una tarea que lanza sigue lanzando su error, no el del SDK.
  await assert.rejects(modulo.conCandadoDeCuenta("u2", async () => Promise.reject(new Error("la tarea"))), /la tarea/);
});