/**
 * El cambio de cuenta con el candado de la cuenta destino (D4 de
 * openspec/changes/chat-multicuentas/design.md): del paso 3 al 6 el cambio
 * tiene tomado el candado de B, y prueba lo que la boveda tiene DENTRO.
 *
 * El candado es el real sin navigator.locks (el mutex por pestaña), y su cola
 * vive en esa instancia: el cambio, el llavero y la "otra tarea" de cada
 * prueba comparten la misma. La boveda es la real sobre un window falso; la
 * cookie del cliente principal es un estado del doble.
 */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { AuthApiError, type Session } from "@supabase/supabase-js";
import { instalarWindowFalso } from "./pruebas-entorno";
import { actualizarTokens, buscarCuenta, guardarCuenta, quitarCuenta, type Cuenta } from "./boveda";
import { crearCandado, type Candado } from "./candado";
import { aplicarCuenta, cambiarACuenta, reiniciarCambioParaPruebas, type PuertoCambio } from "./cambio";
import { SesionDeCuentaNoDisponible, crearLlavero, type Llavero } from "./llavero";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const ETIQUETAS: Record<string, string> = { [A]: "A", [B]: "B" };
const MIN = 60_000;

function jwt(claims: Record<string, unknown>): string {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify(claims))}.firma`;
}

/** Con una hora por delante, medida con el reloj REAL: el paso 1 usa Date.now(). */
function sesion(userId: string, sufijo: string): Session {
  return {
    access_token: `access-${sufijo}`,
    refresh_token: `refresh-${sufijo}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor((Date.now() + 3600_000) / 1000),
    user: { id: userId, email: `${ETIQUETAS[userId]?.toLowerCase()}@correo.mx`, app_metadata: {}, user_metadata: {}, aud: "authenticated", created_at: "" },
  };
}

/** A B le quedan 2 min (o `vidaMs`): por debajo del umbral, el llavero SI quiere refrescarla (y hace cola en su candado). */
function cuentaB(refreshToken = "refresh-B1", vidaMs = 2 * MIN): Cuenta {
  const accessToken = jwt({ sub: B, exp: Math.floor((Date.now() + vidaMs) / 1000) });
  return { userId: B, email: "b@correo.mx", nombre: "Tienda B", username: "tiendab", foto: null, accessToken, refreshToken, ultimoUso: 1 };
}

const unTurno = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface Opciones {
  /** null: sin cookie (como tras cerrar sesion). Por defecto, A. */
  cookie?: null;
  /** `probar` no contesta hasta soltarProbar(): el cambio se queda en el paso 3. */
  detenerProbar?: boolean;
  /** setSession(B) contesta session_not_found y auth-js borra la cookie. */
  setSessionFalla?: boolean;
}

/**
 * El puerto del cambio y un candado compartido. `registro` lleva solo lo que
 * importa del orden: entrar y salir del candado, probar y setSession.
 */
function mundo(opciones: Opciones = {}) {
  const registro: string[] = [];
  const probados: string[] = [];
  const sesionA = sesion(A, "A");
  const sesionB = sesion(B, "B-nuevo");
  let cookie: Session | null = opciones.cookie === null ? null : sesionA;

  const esperas = new Map<string, Array<() => void>>();
  const real = crearCandado({ locks: () => null, avisarSinLocks: () => {} });
  const candado: Candado = (userId, tarea, opcionesDelCandado) => {
    for (const avisar of esperas.get(userId) ?? []) avisar();
    esperas.delete(userId);
    const etiqueta = ETIQUETAS[userId] ?? userId;
    return real(userId, async () => {
      registro.push(`candado:${etiqueta}:entra`);
      try {
        return await tarea();
      } finally {
        registro.push(`candado:${etiqueta}:sale`);
      }
    }, opcionesDelCandado);
  };

  let avisarProbando: () => void = () => {};
  const probando = new Promise<void>((r) => {
    avisarProbando = r;
  });
  let soltarProbar: () => void = () => {};
  const probarSuelto = opciones.detenerProbar
    ? new Promise<void>((r) => {
        soltarProbar = r;
      })
    : Promise.resolve();

  const puerto: PuertoCambio = {
    principal: {
      async getSession() {
        return { data: { session: cookie }, error: null };
      },
      async refreshSession() {
        return { data: { session: cookie }, error: null };
      },
      async setSession(tokens) {
        registro.push("setSession");
        if (tokens.refresh_token !== sesionB.refresh_token) {
          // Restaurar A con los tokens del paso 1.
          cookie = sesionA;
          return { data: { session: sesionA }, error: null };
        }
        if (opciones.setSessionFalla) {
          cookie = null;
          return { data: { session: null }, error: new AuthApiError("Session not found", 403, "session_not_found") };
        }
        cookie = sesionB;
        return { data: { session: sesionB }, error: null };
      },
    },
    async probar(tokens) {
      registro.push("probar");
      probados.push(tokens.refreshToken);
      avisarProbando();
      await probarSuelto;
      return { ok: true, sesion: sesionB };
    },
    async soltarTokenPush() {},
    boveda: { guardar: guardarCuenta, quitar: quitarCuenta, buscar: buscarCuenta },
    marcar: () => {},
    desmarcar: () => {},
    candado,
    reportar: () => {},
  };

  return {
    puerto,
    candado,
    registro,
    probados,
    /** El userId de la cookie del cliente principal. */
    cookie: (): string | null => cookie?.user.id ?? null,
    /** Se cumple cuando alguien pide el candado de `userId` despues de esta llamada. */
    cuandoPida(userId: string): Promise<void> {
      return new Promise((r) => esperas.set(userId, [...(esperas.get(userId) ?? []), r]));
    },
    /** Se cumple cuando el cambio llega a `probar`. */
    probando,
    soltarProbar: () => soltarProbar(),
  };
}

/** Otra pestaña (o el llavero) con el candado de `userId` tomado; `antesDeSoltar` corre dentro. */
function otraTarea(candado: Candado, userId: string, antesDeSoltar: () => void) {
  let soltar: () => void = () => {};
  const detenida = new Promise<void>((r) => {
    soltar = r;
  });
  const termina = candado(userId, async () => {
    await detenida;
    antesDeSoltar();
  });
  return { soltar, termina };
}

/** El token, o `estado:<x>` si el llavero lanzo SesionDeCuentaNoDisponible. */
async function pedir(llavero: Llavero, userId: string): Promise<string> {
  try {
    return await llavero.token(userId);
  } catch (error) {
    if (error instanceof SesionDeCuentaNoDisponible) return `estado:${error.estado}`;
    throw error;
  }
}

beforeEach(() => {
  instalarWindowFalso();
  reiniciarCambioParaPruebas();
  guardarCuenta(cuentaB(), 50);
});

test("el cambio toma el candado de B antes de probar y lo suelta tras el paso 6", async () => {
  const m = mundo();
  assert.equal((await cambiarACuenta(cuentaB(), m.puerto)).ok, true);
  assert.deepEqual(m.registro, ["candado:B:entra", "probar", "setSession", "candado:B:sale"]);
});

test("el cambio prueba los tokens releídos dentro del candado", async () => {
  const m = mundo();
  // El llavero de otra pestaña tiene el candado de B y la rota antes de soltarlo.
  const otra = otraTarea(m.candado, B, () => {
    assert.equal(actualizarTokens(B, { accessToken: "access-B2", refreshToken: "refresh-B2" }), true);
  });
  const cambio = cambiarACuenta(cuentaB("refresh-B1"), m.puerto);
  // El cambio ya hace cola en el candado de B (sin candado, ya termino).
  await Promise.race([m.cuandoPida(B), cambio]);
  otra.soltar();
  await otra.termina;
  assert.equal((await cambio).ok, true);
  assert.deepEqual(m.probados, ["refresh-B2"]);
});

test("el llavero no refresca B mientras el cambio tiene su candado", async () => {
  // 5 s de vida, menos que MARGEN_VIDA_MS: el llavero tiene que esperar al
  // candado. Con mas, devolveria el token vigente en el acto y renovaria por detras.
  guardarCuenta(cuentaB("refresh-B1", 5_000), 50);
  const m = mundo({ detenerProbar: true });
  const activas: Array<string | null> = [];
  let refrescos = 0;
  const llavero = crearLlavero({
    ahora: () => Date.now(),
    leer: buscarCuenta,
    guardarTokens: actualizarTokens,
    quitar: quitarCuenta,
    async cuentaActiva() {
      activas.push(m.cookie());
      return m.cookie();
    },
    // La marca de cambio en curso caduca a los 60 s: aqui se da por caducada,
    // para que lo unico que frene al llavero sea el candado.
    cambioEnCurso: () => false,
    async refrescar() {
      refrescos += 1;
      return { ok: true, sesion: sesion(B, "B-llavero") };
    },
    candado: m.candado,
    reportar: () => {},
  });
  const cambio = cambiarACuenta(cuentaB(), m.puerto);
  // El cambio esta en el paso 3, con el candado de B tomado.
  await Promise.race([m.probando, cambio]);
  const pedido = pedir(llavero, B);
  // Un turno entero para el llavero: sin candado, refrescaria aqui mismo.
  await unTurno();
  m.soltarProbar();
  assert.equal((await cambio).ok, true);
  assert.equal(await pedido, "estado:activa");
  assert.deepEqual(activas, [B]);
  assert.equal(refrescos, 0);
});

test("si B ya no está dentro del candado, falla como vencida sin tocar la cookie", async () => {
  const m = mundo();
  // Quitar B (o el llavero, con un 4xx) tiene su candado y la saca de la boveda.
  const otra = otraTarea(m.candado, B, () => quitarCuenta(B));
  const cambio = cambiarACuenta(cuentaB(), m.puerto);
  await Promise.race([m.cuandoPida(B), cambio]);
  otra.soltar();
  await otra.termina;
  assert.deepEqual(await cambio, { ok: false, motivo: "vencida", mensaje: "La sesión de Tienda B venció. Vuelve a entrar." });
  assert.equal(m.registro.filter((evento) => evento === "setSession").length, 0);
  assert.deepEqual(m.probados, []);
  assert.equal(m.cookie(), A);
  assert.equal(buscarCuenta(B), null);
});

test("aplicarCuenta también toma el candado", async () => {
  const m = mundo({ cookie: null });
  assert.equal((await aplicarCuenta(cuentaB(), m.puerto)).ok, true);
  assert.deepEqual(m.registro, ["candado:B:entra", "probar", "setSession", "candado:B:sale"]);
});

test("lo que arregla un fallo del paso 6 también va dentro del candado", async () => {
  const m = mundo({ setSessionFalla: true });
  const r = await cambiarACuenta(cuentaB(), m.puerto);
  assert.equal(r.ok ? null : r.motivo, "vencida");
  // auth-js borro la cookie al fallar setSession(B): A se restaura antes de soltar el candado de B.
  assert.deepEqual(m.registro, ["candado:B:entra", "probar", "setSession", "setSession", "candado:B:sale"]);
  assert.equal(m.cookie(), A);
});
