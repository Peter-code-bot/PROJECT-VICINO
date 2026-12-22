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
import { AuthApiError, type Session } from "@supabase/supabase-js";
import { borrarPistasDeCuenta, guardarPista, leerPista } from "@/lib/chat/pista-de-cuenta";
import { instalarWindowFalso } from "./pruebas-entorno";
import { actualizarTokens, buscarCuenta, guardarCuenta, quitarCuenta, type Cuenta } from "./boveda";
import { EsperaDeCandadoAgotada, crearCandado, type Candado } from "./candado";
import { SesionDeCuentaNoDisponible, crearLlavero } from "./llavero";
import { revocarConCandado, type PuertoRevocarGuardada } from "./revocar-guardada";
import { TOPE_ESPERA_CANDADO_MS, type ResultadoRevocar } from "./sesion-aislada";

const A = "00000000-0000-4000-8000-00000000000a";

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
  /** La revocacion no contesta hasta que esto se cumple: Quitar se queda con el candado tomado. */
  revocarDetenido?: Promise<void>;
}

/**
 * `registro` lleva entrar y salir del candado, con que refresh token se revoco
 * y cuando sale la cuenta de la boveda. `topes`, el tope pedido en cada toma.
 */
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
      await opciones.revocarDetenido;
      return opciones.resultado ?? { ok: true, yaInvalida: false };
    },
    actualizarTokens,
    guardar: guardarCuenta,
    quitar(userId) {
      registro.push("quitar");
      return quitarCuenta(userId);
    },
    // Las de verdad, sobre el sessionStorage del window falso.
    olvidarPistas: borrarPistasDeCuenta,
  };
  return { puerto, registro, topes, real, candado };
}

const sinRed = (): ResultadoRevocar => ({ ok: false, clase: "red", error: new Error("sin red") });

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

test("revoca y saca la cuenta de la bóveda dentro del candado, y devuelve su resultado", async () => {
  for (const resultado of [{ ok: true, yaInvalida: false }, { ok: true, yaInvalida: true }] as const) {
    guardarCuenta(cuentaB(), 50);
    const m = mundo({ resultado });
    assert.deepEqual(await revocarConCandado(cuentaB(), m.puerto), resultado);
    // La cuenta sale ANTES de soltar el candado.
    assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1", "quitar", "candado:sale"]);
    assert.equal(buscarCuenta(B), null);
  }
});

test("revocada, sus pistas de chat se borran de esta pestaña; con un fallo de red, se quedan", async () => {
  const C = "00000000-0000-4000-8000-00000000000c";
  const [CHAT_1, CHAT_2, CHAT_3] = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002", "10000000-0000-4000-8000-000000000003"];
  guardarPista(CHAT_1, B);
  guardarPista(CHAT_2, C);
  guardarPista(CHAT_3, B);

  // Sin revocar (red), B sigue en el telefono: sus pistas tambien.
  await revocarConCandado(cuentaB(), mundo({ resultado: sinRed() }).puerto);
  assert.deepEqual([leerPista(CHAT_1), leerPista(CHAT_2), leerPista(CHAT_3)], [B, C, B]);

  await revocarConCandado(cuentaB(), mundo().puerto);
  assert.deepEqual([leerPista(CHAT_1), leerPista(CHAT_2), leerPista(CHAT_3)], [null, C, null]);
});

test("si se revocó y no se pudo escribir en la bóveda, el resultado dice que sigue guardada; al reintentar, sale", async () => {
  const ventana = instalarWindowFalso();
  guardarCuenta(cuentaB(), 50);
  ventana.localStorage.lleno = true;
  assert.deepEqual(await revocarConCandado(cuentaB(), mundo().puerto), { ok: true, yaInvalida: false, sigueGuardada: true });
  assert.equal(buscarCuenta(B)?.refreshToken, "refresh-B1");

  ventana.localStorage.lleno = false;
  // Lo que contesta Auth a una sesion ya cerrada: no habia nada que revocar.
  assert.deepEqual(await revocarConCandado(cuentaB(), mundo({ resultado: { ok: true, yaInvalida: true } }).puerto), { ok: true, yaInvalida: true });
  assert.equal(buscarCuenta(B), null);
});

test("revocada con tokens rotados, también sale de la bóveda", async () => {
  const m = mundo({ rotarA: "B3" });
  assert.deepEqual(await revocarConCandado(cuentaB(), m.puerto), { ok: true, yaInvalida: false });
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1", "quitar", "candado:sale"]);
  assert.equal(buscarCuenta(B), null);
});

test("el llavero de otra pestaña que espera el candado ya no encuentra la cuenta: no refresca con los tokens revocados", async () => {
  let soltarRevocar: () => void = () => {};
  const m = mundo({
    revocarDetenido: new Promise<void>((r) => {
      soltarRevocar = r;
    }),
  });
  const refrescos: string[] = [];
  const vencidas: string[] = [];
  const llavero = crearLlavero({
    ahora: () => Date.now(),
    leer: buscarCuenta,
    guardarTokens: actualizarTokens,
    quitar: quitarCuenta,
    cuentaActiva: async () => A,
    cambioEnCurso: () => false,
    async refrescar(tokens) {
      refrescos.push(tokens.refreshToken);
      // Lo que contestaria /token a un refresh token ya revocado.
      return { ok: false, clase: "credencial", error: new AuthApiError("Invalid Refresh Token: Refresh Token Not Found", 400, "refresh_token_not_found") };
    },
    candado: m.candado,
    reportar: () => {},
  });
  llavero.suscribirVencidas((cuenta) => vencidas.push(cuenta.nombre));

  // Quitar tiene el candado de B y esta revocando.
  const revocacion = revocarConCandado(cuentaB(), m.puerto);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1"]);
  // El token de B (sin `exp` legible) ya no sirve: el llavero hace cola en el candado.
  const pedido = llavero.token(B).then(
    () => "token",
    (error: unknown) => (error instanceof SesionDeCuentaNoDisponible ? `estado:${error.estado}` : String(error)),
  );
  soltarRevocar();
  assert.deepEqual(await revocacion, { ok: true, yaInvalida: false });
  // Al entrar, la cuenta ya no esta: «fuera», sin /token y sin el aviso de «vencio» de una cuenta quitada a proposito.
  assert.equal(await pedido, "estado:fuera");
  assert.deepEqual(refrescos, []);
  assert.deepEqual(vencidas, []);
});

test("si la entrada ya no está, revoca con la cuenta que trajo quien llama", async () => {
  const m = mundo();
  quitarCuenta(B);
  assert.deepEqual(await revocarConCandado(cuentaB("refresh-B1"), m.puerto), { ok: true, yaInvalida: false });
  assert.deepEqual(m.registro, ["candado:entra", "revocar:refresh-B1", "quitar", "candado:sale"]);
  // Sin tokens rotados no se vuelve a guardar.
  assert.equal(buscarCuenta(B), null);
});

test("con un /logout fallido, los tokens rotados reescriben la entrada sin subir ultimoUso", async () => {
  const m = mundo({ rotarA: "B3", resultado: sinRed() });
  await revocarConCandado(cuentaB(), m.puerto);
  const guardada = buscarCuenta(B);
  assert.equal(guardada?.accessToken, "access-B3");
  assert.equal(guardada?.refreshToken, "refresh-B3");
  assert.equal(guardada?.ultimoUso, 50);
});

test("con un /logout fallido y la entrada ya fuera, los tokens rotados vuelven a guardar la cuenta", async () => {
  const m = mundo({ rotarA: "B3", resultado: sinRed() });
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
