import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { inspect } from "node:util";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { borrarPistasDeCuenta, guardarPista, leerPista } from "@/lib/chat/pista-de-cuenta";
import { instalarWindowFalso } from "./pruebas-entorno";
import { actualizarTokens, buscarCuenta, cuentaMasReciente, cuentasDormidas, guardarCuenta, leerCuentas, quitarCuenta, vaciarBoveda, type Cuenta } from "./boveda";
import { crearCandado, type Candado, type GestorDeCandados } from "./candado";
import { cerrarSesionConCuentas, type PuertoCierre } from "./cierre";
import { revocarConCandado } from "./revocar-guardada";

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
  /** La siguiente tiene segundo factor y su sesion no ha puesto el codigo. */
  faltaCodigo?: true;
  /** El paso en el que auth-js borra la cookie: Auth contesto 429 o 500 al renovarla. */
  cookieSePierdeEn?: "sesionActual" | "soltarPush" | "signOut";
  cerrarCopia?: "falla" | "lanza";
}

/** La pantalla enseña A en todas las pruebas. */
function cerrar(p: PuertoCierre, opciones: { todas?: boolean } = {}) {
  return cerrarSesionConCuentas(p, { cuenta: A, ...opciones });
}

/**
 * Los argumentos de los reportes como texto. JSON.stringify deja fuera el
 * mensaje, la pila y la causa de un Error, y es justo donde un id podria viajar
 * a Sentry (exception.value); aqui entran.
 */
function comoTexto(valor: unknown): string {
  return JSON.stringify(valor, (_clave, v: unknown) =>
    v instanceof Error ? { ...v, name: v.name, message: v.message, stack: v.stack, cause: v.cause } : v,
  );
}

function puerto(e: Escenario) {
  const llamadas: string[] = [];
  const reportes: string[] = [];
  /** Lo que cierre.ts saca de la boveda por su cuenta, fuera de revocar. */
  const quitadasPorCierre: string[] = [];
  /** Lo que acompana a cada reporte, despues del paso: error, nivel y lo demas. */
  const argumentos: unknown[][] = [];
  let cookie = e.activa !== null;
  let marcada = false;
  const llegarA = (paso: Escenario["cookieSePierdeEn"]) => {
    if (e.cookieSePierdeEn === paso) cookie = false;
  };
  const p: PuertoCierre = {
    async sesionActual() {
      llamadas.push("sesionActual");
      llegarA("sesionActual");
      if (e.sesionActualLanza) throw new Error("tope");
      return e.activa === undefined ? A : e.activa;
    },
    hayCookie: () => cookie,
    async soltarTokenPush(userId) {
      llamadas.push(`soltarPush:${userId}`);
      llegarA("soltarPush");
    },
    pedirRegistroPush() {
      llamadas.push("pedirRegistroPush");
    },
    async revocar(c) {
      // Sin la marca, una renovacion fallida recarga en /login y deja las que faltan sin revocar.
      llamadas.push(`revocar:${c.userId}${marcada ? "" : " (sin marca)"}`);
      if (e.revocarFalla?.has(c.userId)) return { ok: false, clase: "red", error: new AuthRetryableFetchError("x", 0) };
      // Como revocarCuentaGuardada: revocada, sale de la boveda dentro de su candado.
      quitarCuenta(c.userId);
      return { ok: true, yaInvalida: false };
    },
    async cerrarCopia(copia) {
      // Mientras se habla con Auth, /login ya se puede estar pintando: para entonces no puede seguir en la lista.
      // Y sin la marca, el proveedor de sesion recarga en /login a los 1.5 s y corta la revocacion.
      llamadas.push(`cerrarCopia:${copia.refreshToken}${buscarCuenta(copia.userId) ? " (todavia en la lista)" : ""}${marcada ? "" : " (sin marca)"}`);
      if (e.cerrarCopia === "lanza") throw new Error("tope");
      if (e.cerrarCopia === "falla") return { ok: false, clase: "red", error: new AuthRetryableFetchError("x", 0) };
      return { ok: true, yaInvalida: false };
    },
    async signOut() {
      llamadas.push("signOut");
      llegarA("signOut");
      if (e.signOutError === "lanza") throw new Error("tope");
      if (!e.signOutError) cookie = false;
      return { error: e.signOutError ?? null };
    },
    async aplicar(destino) {
      llamadas.push(`aplicar:${destino.userId}`);
      if (e.aplicarFalla === "vencida") {
        quitarCuenta(destino.userId);
        return { ok: false, motivo: "vencida", mensaje: `La sesión de ${destino.nombre} venció. Vuelve a entrar.` };
      }
      if (e.aplicarFalla === "red") return { ok: false, motivo: "red", mensaje: "Sin conexión. Inténtalo de nuevo." };
      return { ok: true, userId: destino.userId, nombre: destino.nombre, ...(e.faltaCodigo && { faltaCodigo: true }) };
    },
    boveda: {
      quitar(userId) {
        quitadasPorCierre.push(userId);
        quitarCuenta(userId);
      },
      buscar: buscarCuenta,
      vaciar: vaciarBoveda,
      cuentaMasReciente,
      cuentasDormidas,
    },
    marcar(userId) {
      llamadas.push(`marcar:${userId}`);
      marcada = true;
    },
    desmarcar() {
      llamadas.push("desmarcar");
      marcada = false;
    },
    reportar: (paso, ...resto: unknown[]) => {
      reportes.push(paso);
      argumentos.push(resto);
    },
    // Las de verdad, sobre el sessionStorage del window falso.
    olvidarPistas: borrarPistasDeCuenta,
  };
  return { p, llamadas, reportes, quitadasPorCierre, argumentos, sigueMarcada: () => marcada };
}

beforeEach(() => {
  instalarWindowFalso();
  guardarCuenta(cuenta(A, "Pedro", 300), 300);
  guardarCuenta(cuenta(B, "Tienda", 200), 200);
  guardarCuenta(cuenta(C, "Vieja", 100), 100);
});

test("con otras cuentas guardadas, cerrar la activa pasa a la mas reciente, con la marca puesta ANTES de signOut y renovada despues", async () => {
  const { p, llamadas } = puerto({});
  const r = await cerrar(p);
  assert.deepEqual(r, { ok: true, siguiente: { userId: B, nombre: "Tienda" } });
  // Hasta que se cierra, la marca es la de A: al recargar se pasa a la que diga la marca.
  assert.deepEqual(llamadas, ["sesionActual", `soltarPush:${A}`, `marcar:${A}`, "signOut", `marcar:${B}`, `aplicar:${B}`]);
  assert.equal(buscarCuenta(A), null);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [B, C]);
});

test("si a la siguiente le falta el codigo de su segundo factor, quien llama se entera", async () => {
  const r = await cerrar(puerto({ faltaCodigo: true }).p);
  assert.deepEqual(r, { ok: true, siguiente: { userId: B, nombre: "Tienda", faltaCodigo: true } });
});

test("si ademas no se pudieron cerrar las otras sesiones, llegan las dos cosas: el aviso y que falta el codigo", async () => {
  const r = await cerrar(puerto({ activa: null, cerrarCopia: "falla", faltaCodigo: true }).p);
  assert.ok(r.ok && r.aviso);
  assert.equal(r.siguiente?.faltaCodigo, true);
});

test("sin otras cuentas, es el cierre de siempre: a /login", async () => {
  quitarCuenta(B);
  quitarCuenta(C);
  const { p, llamadas } = puerto({});
  const r = await cerrar(p);
  assert.deepEqual(r, { ok: true, siguiente: null });
  assert.deepEqual(llamadas, ["sesionActual", `soltarPush:${A}`, "signOut"]);
  assert.equal(leerCuentas().length, 0);
});

test("si signOut falla, la sesion sigue viva: no se navega, se desmarca, las dormidas se quedan y se vuelve a pedir el push", async () => {
  const red = puerto({ signOutError: new AuthRetryableFetchError("x", 0) });
  const r = await cerrar(red.p);
  assert.equal(r.ok, false);
  assert.deepEqual(red.llamadas.slice(-3), ["signOut", "desmarcar", "pedirRegistroPush"]);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [B, C]);
  const tope = puerto({ signOutError: "lanza" });
  assert.equal((await cerrar(tope.p)).ok, false);
  assert.deepEqual(tope.reportes, ["sign_out"]);
});

test("si la siguiente no despierta, se avisa y se va a /login; una vencida ya salio de la boveda", async () => {
  const { p, llamadas } = puerto({ aplicarFalla: "vencida" });
  const r = await cerrar(p);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.siguiente, null);
    assert.match(r.aviso ?? "", /Tienda/);
  }
  assert.equal(llamadas.at(-1), "desmarcar");
  assert.deepEqual(leerCuentas().map((c) => c.userId), [C]);
  const red = puerto({ aplicarFalla: "red" });
  const r2 = await cerrar(red.p);
  assert.equal(r2.ok && r2.siguiente, null);
  assert.deepEqual(red.reportes, ["cierre_siguiente"]);
});

test("la cuenta sale de la lista al tocar «Cerrar sesión», antes de esperar a Auth", async () => {
  // Con Auth lento se queda «Cerrando...» hasta 20 s: quien recargue a medias puede aterrizar en /login.
  const { p } = puerto({});
  let alEmpezar: Cuenta | null | undefined;
  let alSoltarPush: Cuenta | null | undefined;
  await cerrar({
    ...p,
    async sesionActual() {
      alEmpezar = buscarCuenta(A);
      guardarCuenta(cuenta(A, "Pedro", 400), 400); // al leerla se renovo, y su espejo la repuso
      return A;
    },
    async soltarTokenPush() {
      alSoltarPush = buscarCuenta(A);
    },
  });
  assert.equal(alEmpezar, null);
  assert.equal(alSoltarPush, null);
});

test("salir de todas sin cookie: tambien sale antes de revocar las dormidas, que puede tardar", async () => {
  const { p } = puerto({ activa: null });
  const alRevocar: (Cuenta | null)[] = [];
  await cerrar({
    ...p,
    async revocar(dormida) {
      alRevocar.push(buscarCuenta(A));
      return p.revocar(dormida);
    },
  }, { todas: true });
  assert.deepEqual(alRevocar, [null, null]);
});

test("si la cookie ya es de otra cuenta, se cierra la que enseña la pantalla y esa otra no se toca", async () => {
  // Otra pestaña ya paso a B y esta todavia enseña A.
  const { p, llamadas } = puerto({ activa: B });
  assert.deepEqual(await cerrar(p), { ok: true, siguiente: { userId: B, nombre: "Tienda" } });
  assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, "cerrarCopia:r-Pedro", `marcar:${B}`, `aplicar:${B}`]);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [B, C]);
});

test("salir de todas con la cookie de otra cuenta tambien la cierra", async () => {
  const { p, llamadas } = puerto({ activa: B });
  assert.deepEqual(await cerrar(p, { todas: true }), { ok: true, siguiente: null });
  assert.ok(llamadas.includes("signOut"));
  assert.ok(llamadas.includes("cerrarCopia:r-Pedro"));
  assert.equal(leerCuentas().length, 0);
});

test("si no se puede leer la sesion y su cookie sigue ahi, no se cierra nada: se avisa", async () => {
  const lanza = puerto({ sesionActualLanza: true });
  assert.equal((await cerrar(lanza.p)).ok, false);
  assert.deepEqual(lanza.llamadas, ["sesionActual"]);
  assert.deepEqual(lanza.reportes, ["sesion_actual"]);
});

test("sin cookie se cierra la cuenta que enseña la pantalla, con su copia guardada, y se pasa a la que decia el boton", async () => {
  // El proxy borro la cookie y la pantalla sigue pintada con A: signOut() contesta bien sin haber revocado nada.
  const { p, llamadas } = puerto({ activa: null });
  assert.deepEqual(await cerrar(p), { ok: true, siguiente: { userId: B, nombre: "Tienda" } });
  assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, "signOut", "cerrarCopia:r-Pedro", `marcar:${B}`, `aplicar:${B}`]);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [B, C]);
});

test("conteste lo que conteste Auth, tras «Cerrar sesión» esa cuenta ya no está guardada", async () => {
  const error = new AuthRetryableFetchError("x", 0);
  const casos: Array<[string, Escenario, "se cerró" | "no se cerró" | "salió sin confirmar"]> = [
    ["todo bien", {}, "se cerró"],
    ["cerrar contesta un error", { signOutError: error }, "no se cerró"],
    ["cerrar no contesta", { signOutError: "lanza" }, "no se cerró"],
    ["leer la sesión no contesta", { sesionActualLanza: true }, "no se cerró"],
    ["leer la sesión la borró", { sesionActualLanza: true, cookieSePierdeEn: "sesionActual" }, "se cerró"],
    ["soltar el push la borró", { cookieSePierdeEn: "soltarPush" }, "se cerró"],
    ["cerrar la borró", { signOutError: error, cookieSePierdeEn: "signOut" }, "se cerró"],
    ["cerrar la borró sin contestar", { signOutError: "lanza", cookieSePierdeEn: "signOut" }, "se cerró"],
    ["no había cookie", { activa: null }, "se cerró"],
    ["no había cookie y la copia no se pudo cerrar", { activa: null, cerrarCopia: "falla" }, "salió sin confirmar"],
    ["no había cookie y la copia no contesta", { activa: null, cerrarCopia: "lanza" }, "salió sin confirmar"],
  ];
  for (const [nombre, escenario, espera] of casos) {
    instalarWindowFalso();
    guardarCuenta(cuenta(A, "Pedro", 300), 300);
    const { p, llamadas, reportes, sigueMarcada } = puerto(escenario);
    const r = await cerrar(p);
    assert.equal(buscarCuenta(A), null, nombre);
    assert.equal(sigueMarcada(), false, nombre);
    assert.equal(r.ok ? (r.aviso ? "salió sin confirmar" : "se cerró") : "no se cerró", espera, nombre);
    // Sin cookie, la copia es lo unico con lo que se puede cerrar en el servidor.
    const conCopia = llamadas.filter((l) => l.startsWith("cerrarCopia"));
    assert.deepEqual(conCopia, escenario.activa === null || escenario.cookieSePierdeEn ? ["cerrarCopia:r-Pedro"] : [], nombre);
    if (espera === "salió sin confirmar") assert.deepEqual(reportes, ["cerrar_copia"], nombre);
  }
});

test("lo que sale sin confirmar se dice tambien al pasar a la siguiente", async () => {
  const r = await cerrar(puerto({ activa: null, cerrarCopia: "falla" }).p);
  assert.ok(r.ok && r.siguiente?.userId === B);
  assert.match(r.aviso ?? "", /no pudimos cerrar/);
});

test("si la siguiente tampoco despierta, se dicen las dos cosas", async () => {
  const r = await cerrar(puerto({ activa: null, cerrarCopia: "falla", aplicarFalla: "vencida" }).p);
  assert.ok(r.ok && r.siguiente === null);
  assert.match(r.aviso ?? "", /no pudimos cerrar.+La sesión de Tienda venció/);
});

test("salir de todas que pierde la cookie mientras revoca las dormidas: termina, y solo se queda en la lista la que no se pudo", async () => {
  const NO_SE_PUDO = "No se pudo salir de Tienda. Revisa tu conexión y toca «Quitar» en la lista.";
  for (const [escenario, aviso, quedan] of [
    [{}, undefined, []],
    [{ revocarFalla: new Set([B]) }, NO_SE_PUDO, [B]],
    [{ revocarFalla: new Set([B]), cerrarCopia: "falla" }, `Saliste en este dispositivo, pero no pudimos cerrar tus sesiones en los demás. Para cerrarlas, entra de nuevo y cierra sesión. ${NO_SE_PUDO}`, [B]],
  ] satisfies Array<[Escenario, string | undefined, string[]]>) {
    instalarWindowFalso();
    for (const c of [cuenta(A, "Pedro", 300), cuenta(B, "Tienda", 200), cuenta(C, "Vieja", 100)]) guardarCuenta(c, c.ultimoUso);
    const { p, llamadas, sigueMarcada } = puerto(escenario);
    let hayCookie = true;
    const revocar: PuertoCierre["revocar"] = (dormida) => {
      hayCookie = false;
      return p.revocar(dormida);
    };
    const r = await cerrar({ ...p, revocar, hayCookie: () => hayCookie }, { todas: true });
    // Ya no hay sesion a la que volver: `ok` es lo que lleva a /login.
    assert.deepEqual(r, { ok: true, siguiente: null, ...(aviso && { aviso }) });
    assert.deepEqual(leerCuentas().map((c) => c.userId), quedan);
    // La de la pantalla se cierra con su copia. Su push no se intenta soltar: sin sesion no se puede.
    assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, `revocar:${B}`, `marcar:${A}`, `revocar:${C}`, "desmarcar", `marcar:${A}`, "signOut", "cerrarCopia:r-Pedro", "desmarcar"]);
    assert.equal(sigueMarcada(), false);
  }
});

test("salir de todas: si revocar una truena, cuenta como las que fallan y no deja la marca puesta", async () => {
  const { p, reportes, sigueMarcada } = puerto({});
  const revocar: PuertoCierre["revocar"] = async (dormida) => {
    if (dormida.userId === B) throw new Error("inesperado");
    return p.revocar(dormida);
  };
  assert.deepEqual(await cerrar({ ...p, revocar }, { todas: true }), { ok: false, mensaje: "No se pudo salir de Tienda. Revisa tu conexión e inténtalo de nuevo." });
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, B]);
  assert.deepEqual(reportes, ["revocar_dormida"]);
  assert.equal(sigueMarcada(), false);
});

test("al cerrar la copia usa los tokens mas nuevos que haya en la lista", async () => {
  // Renovada mientras se soltaba el push; despues Auth fallo y borro la cookie.
  const { p, llamadas } = puerto({ cookieSePierdeEn: "signOut", signOutError: new AuthRetryableFetchError("x", 0) });
  const soltarTokenPush = async () => {
    guardarCuenta({ ...cuenta(A, "Pedro", 400), refreshToken: "r-nuevo" }, 400);
  };
  await cerrar({ ...p, soltarTokenPush });
  assert.ok(llamadas.includes("cerrarCopia:r-nuevo"));
});

test("sin cookie y sin copia no hay con que cerrarla en los demas dispositivos: se dice", async () => {
  quitarCuenta(A);
  const { p, llamadas } = puerto({ activa: null });
  const r = await cerrar(p);
  assert.match((r.ok && r.aviso) || "", /no pudimos cerrar/);
  assert.ok(!llamadas.some((l) => l.startsWith("cerrarCopia")));
});

test("si al cerrar se renueva la sesion y su espejo la vuelve a guardar, sale otra vez", async () => {
  for (const signOutError of [undefined, new AuthRetryableFetchError("x", 0)]) {
    const { p } = puerto({ signOutError });
    const signOut = () => {
      guardarCuenta(cuenta(A, "Pedro", 400), 400);
      return p.signOut();
    };
    await cerrar({ ...p, signOut });
    assert.equal(buscarCuenta(A), null);
  }
});

test("salir de todas sin cookie: la que enseña la pantalla se cierra con su copia, y si una dormida falla tampoco se queda", async () => {
  const { p, llamadas } = puerto({ activa: null });
  assert.deepEqual(await cerrar(p, { todas: true }), { ok: true, siguiente: null });
  // La marca va antes de signOut(): cada SIGNED_OUT sin ella deja al proveedor otra recarga pendiente.
  assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, `revocar:${B}`, `marcar:${A}`, `revocar:${C}`, "desmarcar", `marcar:${A}`, "signOut", "cerrarCopia:r-Pedro", "desmarcar"]);
  assert.equal(leerCuentas().length, 0);

  guardarCuenta(cuenta(A, "Pedro", 300), 300);
  guardarCuenta(cuenta(C, "Vieja", 100), 100);
  const r = await cerrar(puerto({ activa: null, revocarFalla: new Set([C]) }).p, { todas: true });
  assert.match((r.ok && r.aviso) || "", /No se pudo salir de Vieja/);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [C]);
});

test("salir de todas revoca cada dormida ANTES de tocar la activa y deja la boveda vacia", async () => {
  const { p, llamadas } = puerto({});
  const r = await cerrar(p, { todas: true });
  assert.deepEqual(r, { ok: true, siguiente: null });
  // La marca cubre solo las dormidas: el cierre de la activa es el de siempre, y las otras pestañas no esperan de mas.
  assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, `revocar:${B}`, `marcar:${A}`, `revocar:${C}`, "desmarcar", `soltarPush:${A}`, "signOut"]);
  assert.equal(leerCuentas().length, 0);
});

test("las pistas de chat de la cuenta que se va se borran de esta pestaña tras el signOut; si no se cerró, se quedan", async () => {
  const [CHAT_1, CHAT_2] = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];
  const pistas = (): Array<string | null> => [leerPista(CHAT_1), leerPista(CHAT_2)];
  // A tuvo una pista de cuando estaba dormida en esta pestaña; B, la suya.
  guardarPista(CHAT_1, A);
  guardarPista(CHAT_2, B);

  // signOut falla: A sigue con su sesion, y sus pistas tambien.
  assert.equal((await cerrar(puerto({ signOutError: new AuthRetryableFetchError("x", 0) }).p)).ok, false);
  assert.deepEqual(pistas(), [A, B]);

  // Cerrar la sesion de A, que pasa a B: sale A.
  assert.deepEqual(await cerrar(puerto({}).p), { ok: true, siguiente: { userId: B, nombre: "Tienda" } });
  assert.deepEqual(pistas(), [null, B]);

  // Salir de todas, igual. Las de las dormidas las borra revocar (revocar-guardada.ts).
  guardarPista(CHAT_1, A);
  assert.deepEqual(await cerrar(puerto({}).p, { todas: true }), { ok: true, siguiente: null });
  assert.deepEqual(pistas(), [null, B]);
});

test("salir de todas no saca las dormidas de la bóveda por su cuenta: lo hace revocar, dentro del candado de cada una", async () => {
  // Fuera del candado, el llavero de otra pestaña podia entrar entre la
  // revocacion y el borrado, refrescar con los tokens revocados y avisar
  // «La sesion de X vencio» de una cuenta que se estaba quitando a proposito.
  const { p, quitadasPorCierre } = puerto({});
  assert.deepEqual(await cerrar(p, { todas: true }), { ok: true, siguiente: null });
  // Solo la activa: antes de cerrarla y despues, por si el espejo la repuso.
  assert.deepEqual(quitadasPorCierre, [A, A]);
  assert.equal(leerCuentas().length, 0);

  // Con una fallida, igual: las revocadas ya salieron en revocar y la fallida se queda.
  guardarCuenta(cuenta(A, "Pedro", 300), 300);
  guardarCuenta(cuenta(B, "Tienda", 200), 200);
  guardarCuenta(cuenta(C, "Vieja", 100), 100);
  const fallida = puerto({ revocarFalla: new Set([C]) });
  assert.equal((await cerrar(fallida.p, { todas: true })).ok, false);
  assert.deepEqual(fallida.quitadasPorCierre, []);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, C]);
});

/**
 * `revocar` como revocarCuentaGuardada (puertos.ts): revocarConCandado con el
 * candado real sobre `gestor`, y una revocacion que sale bien. El tope es de
 * 20 ms: el real (TOPE_ESPERA_CANDADO_MS, 100 s) no se puede esperar aqui.
 */
function revocarConLocks(gestor: GestorDeCandados): PuertoCierre["revocar"] {
  const real = crearCandado({ locks: () => gestor, avisarSinLocks: () => {} });
  const candado: Candado = (userId, tarea, opciones) => real(userId, tarea, opciones && { esperaMaxMs: 20 });
  return (dormida) =>
    revocarConCandado(dormida, {
      candado,
      buscar: buscarCuenta,
      revocar: async () => ({ ok: true, yaInvalida: false }),
      actualizarTokens,
      guardar: guardarCuenta,
      quitar: quitarCuenta,
      olvidarPistas: borrarPistasDeCuenta,
    });
}

/** Lo que tarde `promesa` (o lo que rechace), o "sigue esperando" si pasa de `ms`: un cierre colgado no cuelga la prueba. */
function aTiempo<T>(promesa: Promise<T>, ms = 500): Promise<T | unknown> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const plazo = new Promise<"sigue esperando">((r) => {
    reloj = setTimeout(() => r("sigue esperando"), ms);
  });
  return Promise.race([promesa.catch((e: unknown) => e), plazo]).finally(() => clearTimeout(reloj));
}

test("salir de todas con un navigator.locks que rechaza: revoca cada dormida en la cola de la pestaña y termina", async () => {
  // Rechaza al pedirlo (documento inactivo): antes, salir de todas rechazaba y la pantalla se quedaba cargando.
  const rechaza: GestorDeCandados = { request: () => Promise.reject(new DOMException("documento inactivo", "InvalidStateError")) };
  const { p, llamadas } = puerto({});
  const r = await aTiempo(cerrar({ ...p, revocar: revocarConLocks(rechaza) }, { todas: true }));
  assert.deepEqual(r, { ok: true, siguiente: null });
  assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, `marcar:${A}`, "desmarcar", `soltarPush:${A}`, "signOut"]);
  assert.equal(leerCuentas().length, 0);
});

test("salir de todas con un navigator.locks que no contesta nunca, ni a la señal: se rinde al tope con el aviso de red, sin colgarse", async () => {
  const sordo: GestorDeCandados = { request: () => new Promise<never>(() => {}) };
  const { p, llamadas } = puerto({});
  const r = await aTiempo(cerrar({ ...p, revocar: revocarConLocks(sordo) }, { todas: true }));
  assert.deepEqual(r, { ok: false, mensaje: "No se pudo salir de Tienda, Vieja. Revisa tu conexión e inténtalo de nuevo." });
  // Nada se revoco ni salio: la activa sigue con su push, y las dormidas en la boveda para reintentar.
  assert.deepEqual(llamadas, ["sesionActual", `marcar:${A}`, `marcar:${A}`, "desmarcar"]);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, B, C]);
});

test("la dormida que no se pudo revocar se reporta sin su id: solo el paso, el error y el nivel", async () => {
  const reportes: unknown[][] = [];
  const { p } = puerto({ revocarFalla: new Set([C]) });
  const r = await cerrar({ ...p, reportar: (...argumentos) => reportes.push(argumentos) }, { todas: true });
  assert.equal(r.ok, false);
  assert.equal(reportes.length, 1);
  const [paso, error, nivel, ...resto] = reportes[0] ?? [];
  assert.equal(paso, "revocar_dormida");
  assert.ok(error instanceof AuthRetryableFetchError);
  assert.equal(nivel, "warning");
  // Nada mas: ni un `extra` con el userId.
  assert.deepEqual(resto, []);
  assert.doesNotMatch(inspect(reportes, { depth: 10 }), new RegExp(C));
});

test("salir de todas se detiene si una dormida no se pudo revocar: la activa sigue viva, con su push, y la fallida sigue en la boveda", async () => {
  const { p, llamadas, reportes, argumentos, sigueMarcada } = puerto({ revocarFalla: new Set([C]) });
  const r = await cerrar(p, { todas: true });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.mensaje, /Vieja/);
  assert.equal(llamadas.includes("signOut"), false);
  assert.equal(llamadas.includes(`soltarPush:${A}`), false);
  assert.equal(sigueMarcada(), false);
  assert.deepEqual(leerCuentas().map((c) => c.userId), [A, C]);
  assert.deepEqual(reportes, ["revocar_dormida"]);
  // El paso ya dice que fallo; el id de la cuenta dormida no viaja a Sentry.
  assert.ok(!comoTexto(argumentos).includes(C), "el reporte lleva el userId de la cuenta dormida");
});
