import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { borrarPistasDeCuenta, guardarPista, leerPista } from "@/lib/chat/pista-de-cuenta";
import { instalarWindowFalso } from "./pruebas-entorno";
import { buscarCuenta, cuentaMasReciente, cuentasDormidas, guardarCuenta, leerCuentas, quitarCuenta, vaciarBoveda, type Cuenta } from "./boveda";
import { cerrarSesionConCuentas, type PuertoCierre } from "./cierre";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

function cuenta(userId: string, nombre: string, ultimoUso: number): Cuenta {
  return { userId, email: `${nombre.toLowerCase()}@x`, nombre, username: null, foto: null, accessToken: `a-${nombre}`, refreshToken: `r-${nombre}`, ultimoUso };
}

interface Escenario {
  activa?: string | null;
  sesionActualLanza?: boolean;
  revocarFalla?: Set<string>;
  signOutError?: AuthRetryableFetchError | "lanza";
  aplicarFalla?: "vencida" | "red";
}

function puerto(e: Escenario) {
  const llamadas: string[] = [];
  const reportes: string[] = [];
  /** Lo que cierre.ts saca de la boveda por su cuenta, fuera de revocar. */
  const quitadasPorCierre: string[] = [];
  const p: PuertoCierre = {
    async sesionActual() {
      llamadas.push("sesionActual");
      if (e.sesionActualLanza) throw new Error("tope");
      return e.activa === undefined ? A : e.activa;
    },
    async soltarTokenPush(userId) {
      llamadas.push(`soltarPush:${userId}`);
    },
    pedirRegistroPush() {
      llamadas.push("pedirRegistroPush");
    },
    async revocar(c) {
      llamadas.push(`revocar:${c.userId}`);
      if (e.revocarFalla?.has(c.userId)) return { ok: false, clase: "red", error: new AuthRetryableFetchError("x", 0) };
      // Como revocarCuentaGuardada: revocada, sale de la boveda dentro de su candado.
      quitarCuenta(c.userId);
      return { ok: true, yaInvalida: false };
    },
    async signOut() {
      llamadas.push("signOut");
      if (e.signOutError === "lanza") throw new Error("tope");
      return { error: e.signOutError ?? null };
    },
    async aplicar(destino) {
      llamadas.push(`aplicar:${destino.userId}`);
      if (e.aplicarFalla === "vencida") {
        quitarCuenta(destino.userId);
        return { ok: false, motivo: "vencida", mensaje: `La sesión de ${destino.nombre} venció. Vuelve a entrar.` };
      }
      if (e.aplicarFalla === "red") return { ok: false, motivo: "red", mensaje: "Sin conexión. Inténtalo de nuevo." };
      return { ok: true, userId: destino.userId, nombre: destino.nombre };
    },
    boveda: {
      quitar(userId) {
        quitadasPorCierre.push(userId);
        quitarCuenta(userId);
      },
      vaciar: vaciarBoveda,
      cuentaMasReciente,
      cuentasDormidas,
    },
    marcar: (userId) => llamadas.push(`marcar:${userId}`),
    desmarcar: () => llamadas.push("desmarcar"),
    reportar: (paso) => reportes.push(paso),
    // Las de verdad, sobre el sessionStorage del window falso.
    olvidarPistas: borrarPistasDeCuenta,
  };
  return { p, llamadas, reportes, quitadasPorCierre };
}

beforeEach(() => {
  instalarWindowFalso();
  guardarCuenta(cuenta(A, "Pedro", 300), 300);
  guardarCuenta(cuenta(B, "Tienda", 200), 200);
  guardarCuenta(cuenta(C, "Vieja", 100), 100);
});

test("con otras cuentas guardadas, cerrar la activa pasa a la mas reciente, con la marca puesta ANTES de signOut y renovada despues", async () => {
  const { p, llamadas } = puerto({});
  const r = await cerrarSesionConCuentas(p);
  assert.deepEqual(r, { ok: true, siguiente: { userId: B, nombre: "Tienda" } });
  assert.deepEqual(llamadas, ["sesionActual", `soltarPush:${A}`, `marcar:${B}`, "signOut", `marcar:${B}`, `aplicar:${B}`]);
  assert.equal(buscarCuenta(A), null);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [B, C]);
});

test("sin otras cuentas, es el cierre de siempre: a /login", async () => {
  quitarCuenta(B);
  quitarCuenta(C);
  const { p, llamadas } = puerto({});
  const r = await cerrarSesionConCuentas(p);
  assert.deepEqual(r, { ok: true, siguiente: null });
  assert.deepEqual(llamadas, ["sesionActual", `soltarPush:${A}`, "signOut"]);
  assert.equal(leerCuentas().length, 0);
});

test("si signOut falla, la sesion sigue viva: no se navega, se desmarca, nada sale de la boveda y se vuelve a pedir el push", async () => {
  const red = puerto({ signOutError: new AuthRetryableFetchError("x", 0) });
  const r = await cerrarSesionConCuentas(red.p);
  assert.equal(r.ok, false);
  assert.deepEqual(red.llamadas.slice(-3), ["signOut", "desmarcar", "pedirRegistroPush"]);
  assert.equal(leerCuentas().length, 3);
  const tope = puerto({ signOutError: "lanza" });
  assert.equal((await cerrarSesionConCuentas(tope.p)).ok, false);
  assert.deepEqual(tope.reportes, ["sign_out"]);
});

test("si la siguiente no despierta, se avisa y se va a /login; una vencida ya salio de la boveda", async () => {
  const { p, llamadas } = puerto({ aplicarFalla: "vencida" });
  const r = await cerrarSesionConCuentas(p);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.siguiente, null);
    assert.match(r.aviso ?? "", /Tienda/);
  }
  assert.equal(llamadas.at(-1), "desmarcar");
  assert.deepEqual(leerCuentas().map((c) => c.userId), [C]);
  const red = puerto({ aplicarFalla: "red" });
  const r2 = await cerrarSesionConCuentas(red.p);
  assert.equal(r2.ok && r2.siguiente, null);
  assert.deepEqual(red.reportes, ["cierre_siguiente"]);
});

test("la cuenta que se va se resuelve con la cookie, sin red: sin sesion local no hay siguiente, y si no se puede leer no se cierra nada", async () => {
  // Sin cookie: la "mas reciente" de la boveda es A (su propio espejo), asi
  // que no se inventa una siguiente: se cierra y se va a /login.
  const { p, llamadas } = puerto({ activa: null });
  const r = await cerrarSesionConCuentas(p);
  assert.deepEqual(r, { ok: true, siguiente: null });
  assert.deepEqual(llamadas, ["sesionActual", "signOut"]);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, B, C], "la boveda no se toca");
  // Si leer la cookie falla (tope, o auth-js la borro por un 429 al refrescar
  // por dentro), cerrar "a ciegas" volvia a entrar en la propia A: no se hace.
  const lanza = puerto({ sesionActualLanza: true });
  const r2 = await cerrarSesionConCuentas(lanza.p);
  assert.equal(r2.ok, false);
  assert.deepEqual(lanza.llamadas, ["sesionActual"]);
  assert.deepEqual(lanza.reportes, ["sesion_actual"]);
});

test("salir de todas revoca cada dormida ANTES de tocar la activa y deja la boveda vacia", async () => {
  const { p, llamadas } = puerto({});
  const r = await cerrarSesionConCuentas(p, { todas: true });
  assert.deepEqual(r, { ok: true, siguiente: null });
  assert.deepEqual(llamadas, ["sesionActual", `revocar:${B}`, `revocar:${C}`, `soltarPush:${A}`, "signOut"]);
  assert.equal(leerCuentas().length, 0);
});

test("las pistas de chat de la cuenta que se va se borran de esta pestaña tras el signOut; si no se cerró, se quedan", async () => {
  const [CHAT_1, CHAT_2] = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];
  const pistas = (): Array<string | null> => [leerPista(CHAT_1), leerPista(CHAT_2)];
  // A tuvo una pista de cuando estaba dormida en esta pestaña; B, la suya.
  guardarPista(CHAT_1, A);
  guardarPista(CHAT_2, B);

  // signOut falla: A sigue con su sesion, y sus pistas tambien.
  assert.equal((await cerrarSesionConCuentas(puerto({ signOutError: new AuthRetryableFetchError("x", 0) }).p)).ok, false);
  assert.deepEqual(pistas(), [A, B]);

  // Cerrar la sesion de A, que pasa a B: sale A.
  assert.deepEqual(await cerrarSesionConCuentas(puerto({}).p), { ok: true, siguiente: { userId: B, nombre: "Tienda" } });
  assert.deepEqual(pistas(), [null, B]);

  // Salir de todas, igual. Las de las dormidas las borra revocar (revocar-guardada.ts).
  guardarPista(CHAT_1, A);
  assert.deepEqual(await cerrarSesionConCuentas(puerto({}).p, { todas: true }), { ok: true, siguiente: null });
  assert.deepEqual(pistas(), [null, B]);
});

test("salir de todas no saca las dormidas de la bóveda por su cuenta: lo hace revocar, dentro del candado de cada una", async () => {
  // Fuera del candado, el llavero de otra pestaña podia entrar entre la
  // revocacion y el borrado, refrescar con los tokens revocados y avisar
  // «La sesion de X vencio» de una cuenta que se estaba quitando a proposito.
  const { p, quitadasPorCierre } = puerto({});
  assert.deepEqual(await cerrarSesionConCuentas(p, { todas: true }), { ok: true, siguiente: null });
  // Solo la activa, tras el signOut.
  assert.deepEqual(quitadasPorCierre, [A]);
  assert.equal(leerCuentas().length, 0);

  // Con una fallida, igual: las revocadas ya salieron en revocar y la fallida se queda.
  guardarCuenta(cuenta(A, "Pedro", 300), 300);
  guardarCuenta(cuenta(B, "Tienda", 200), 200);
  guardarCuenta(cuenta(C, "Vieja", 100), 100);
  const fallida = puerto({ revocarFalla: new Set([C]) });
  assert.equal((await cerrarSesionConCuentas(fallida.p, { todas: true })).ok, false);
  assert.deepEqual(fallida.quitadasPorCierre, []);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, C]);
});

test("salir de todas se detiene si una dormida no se pudo revocar: la activa sigue viva, con su push, y la fallida sigue en la boveda", async () => {
  const { p, llamadas, reportes } = puerto({ revocarFalla: new Set([C]) });
  const r = await cerrarSesionConCuentas(p, { todas: true });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.mensaje, /Vieja/);
  assert.equal(llamadas.includes("signOut"), false);
  assert.equal(llamadas.includes(`soltarPush:${A}`), false);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, C]);
  assert.deepEqual(reportes, ["revocar_dormida"]);
});
