/**
 * Revocar la sesion guardada de una cuenta (Quitar y Salir de todas) con el
 * candado de esa cuenta y su entrada releida DENTRO (revocar-guardada.ts).
 *
 * El candado es el real sin navigator.locks (el mutex por pestaña). La "otra
 * tarea" usa la misma instancia, sin pasar por el registro. La boveda es la
 * real sobre un window falso; la revocacion es un doble.
 */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import type { Session } from "@supabase/supabase-js";
import { instalarWindowFalso } from "./pruebas-entorno";
import { actualizarTokens, buscarCuenta, guardarCuenta, quitarCuenta, type Cuenta } from "./boveda";
import { EsperaDeCandadoAgotada, crearCandado, type Candado } from "./candado";
import { revocarConCandado, type PuertoRevocarGuardada } from "./revocar-guardada";
import { TOPE_ESPERA_CANDADO_MS, type ResultadoRevocar } from "./sesion-aislada";

const B = "00000000-0000-4000-8000-00000000000b";

function cuentaB(refreshToken = "refresh-B1"): Cuenta {
  return { userId: B, email: "b@correo.mx", nombre: "Tienda B", username: "tiendab", foto: null, accessToken: "access-B1", refreshToken, ultimoUso: 1 };
}

/** La sesion con la que GoTrue contesta tras rotar el refresh token. */
function sesionRotada(sufijo: string): Session {
  return {
    access_token: `access-${sufijo}`,
    refresh_token: `refresh-${sufijo}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor((Date.now() + 3600_000) / 1000),
    user: { id: B, email: "b@correo.mx", app_metadata: {}, user_metadata: {}, aud: "authenticated", created_at: "" },
  };
}

interface Opciones {
  /** La revocacion rota el refresh token a `access-<x>`/`refresh-<x>` (llama a alRotar). */
  rotarA?: string;
  /** Lo que contesta la revocacion. Por defecto, ok. */
  resultado?: ResultadoRevocar;
  /** El tope con el que se pide el candado aqui: el real (TOPE_ESPERA_CANDADO_MS) es demasiado para esperarlo en una prueba. */
  esperaCandadoMs?: number;
}

/** `registro` lleva entrar y salir del candado, y con que refresh token se revoco. `topes`, el tope pedido en cada toma. */
function mundo(opciones: Opciones = {}) {
  const registro: string[] = [];
  const topes: Array<number | undefined> = [];
  const real = crearCandado({ locks: () => null, avisarSinLocks: () => {} });
  const candado: Candado = (userId, tarea, opcionesCandado) => {
    topes.push(opcionesCandado?.esperaMaxMs);
    return real(
      userId,
      async () => {
        registro.push("candado:entra");
        try {
          return await tarea();
        } finally {
          registro.push("candado:sale");
        }
      },
      opcionesCandado && { esperaMaxMs: opciones.esperaCandadoMs ?? 1_000 },
    );
  };
  const puerto: PuertoRevocarGuardada = {
    candado,
    buscar: buscarCuenta,
    async revocar(tokens, alRotar) {
      registro.push(`revocar:${tokens.refreshToken}`);
      if (opciones.rotarA) alRotar(sesionRotada(opciones.rotarA));
      return opciones.resultado ?? { ok: true, yaInvalida: false };
    },
    actualizarTokens,
    guardar: guardarCuenta,
  };
  return { puerto, registro, topes, real };
}

/** Lo que tarde `promesa`, o "sigue esperando" si pasa de `ms`: una espera sin tope no cuelga la prueba. */
function aTiempo<T>(promesa: Promise<T>, ms = 300): Promise<T | "sigue esperando"> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const plazo = new Promise<"sigue esperando">((r) => {
    reloj = setTimeout(() => r("sigue esperando"), ms);
  });
  return Promise.race([promesa, plazo]).finally(() => clearTimeout(reloj));
}

/** Otra pestaña (o el llavero) con el candado de B tomado; `antesDeSoltar` corre dentro. */
function otraTarea(candado: Candado, antesDeSoltar: () => void) {
  let soltar: () => void = () => {};
  const detenida = new Promise<void>((r) => {
    soltar = r;
  });
  const termina = candado(B, async () => {
    await detenida;
    antesDeSoltar();
  });
  return { soltar, termina };
}

beforeEach(() => {
  instalarWindowFalso();
  guardarCuenta(cuentaB(), 50);
});

test("revoca dentro del candado de la cuenta y devuelve su resultado", async () => {
  const m = mundo();
  assert.deepEqual(await revocarConCandado(cuentaB(), m.puerto), { ok: true, yaInvalida: false });
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1", "candado:sale"]);
});

test("revoca la entrada releída dentro del candado, no la que trajo quien llama", async () => {
  const m = mundo();
  // El llavero de otra pestaña tiene el candado de B y la rota antes de soltarlo.
  const otra = otraTarea(m.real, () => {
    assert.equal(actualizarTokens(B, { accessToken: "access-B2", refreshToken: "refresh-B2" }), true);
  });
  const revocacion = revocarConCandado(cuentaB("refresh-B1"), m.puerto);
  otra.soltar();
  await otra.termina;
  assert.deepEqual(await revocacion, { ok: true, yaInvalida: false });
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B2", "candado:sale"]);
});

test("si la entrada ya no está, revoca con la cuenta que trajo quien llama", async () => {
  const m = mundo();
  quitarCuenta(B);
  assert.deepEqual(await revocarConCandado(cuentaB("refresh-B1"), m.puerto), { ok: true, yaInvalida: false });
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1", "candado:sale"]);
  // Sin tokens rotados no se vuelve a guardar.
  assert.equal(buscarCuenta(B), null);
});

test("los tokens rotados reescriben la entrada sin subir ultimoUso", async () => {
  const m = mundo({ rotarA: "B3" });
  await revocarConCandado(cuentaB(), m.puerto);
  const guardada = buscarCuenta(B);
  assert.equal(guardada?.accessToken, "access-B3");
  assert.equal(guardada?.refreshToken, "refresh-B3");
  assert.equal(guardada?.ultimoUso, 50);
});

test("si la entrada ya no está, los tokens rotados vuelven a guardar la cuenta", async () => {
  const m = mundo({ rotarA: "B3" });
  quitarCuenta(B);
  await revocarConCandado(cuentaB("refresh-B1"), m.puerto);
  const guardada = buscarCuenta(B);
  assert.equal(guardada?.refreshToken, "refresh-B3");
  assert.equal(guardada?.nombre, "Tienda B");
});

test("si otra pestaña retiene el candado más allá del tope, no revoca y vuelve como un fallo de red", async () => {
  const m = mundo({ esperaCandadoMs: 20 });
  const otra = otraTarea(m.real, () => {});
  const resultado = await aTiempo(revocarConCandado(cuentaB(), m.puerto));
  assert.ok(resultado !== "sigue esperando" && !resultado.ok, `fallo esperado, llego: ${String(resultado)}`);
  // Quitar y Salir de todas ya saben contestar a esto: «revisa tu conexion e intentalo de nuevo».
  assert.equal(resultado.clase, "red");
  assert.ok(resultado.error instanceof EsperaDeCandadoAgotada);
  // Nada corrio, ni al soltar la otra: una revocacion tardia cerraria una cuenta que la persona ve como no quitada.
  otra.soltar();
  await otra.termina;
  assert.deepEqual(m.registro, []);
  assert.equal(buscarCuenta(B)?.refreshToken, "refresh-B1");
  assert.deepEqual(m.topes, [TOPE_ESPERA_CANDADO_MS]);
});

test("un fallo de red se devuelve tal cual y la entrada se queda con los tokens rotados", async () => {
  const error = new Error("sin red");
  const m = mundo({ rotarA: "B3", resultado: { ok: false, clase: "red", error } });
  assert.deepEqual(await revocarConCandado(cuentaB(), m.puerto), { ok: false, clase: "red", error });
  assert.equal(buscarCuenta(B)?.refreshToken, "refresh-B3");
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1", "candado:sale"]);
});
