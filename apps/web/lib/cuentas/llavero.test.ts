import assert from "node:assert/strict";
import test from "node:test";
import { AuthApiError, AuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import type { Cuenta } from "./boveda";
import { crearCandado, type Candado } from "./candado";
import {
  MARGEN_VIDA_MS,
  RETRASOS_REINTENTO_MS,
  SesionDeCuentaNoDisponible,
  crearLlavero,
  type Llavero,
  type PuertoLlavero,
} from "./llavero";
import type { ResultadoProbar, Tokens } from "./sesion-aislada";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const MIN = 60_000;
/** Un instante en segundos exactos: el `exp` del JWT va en segundos. */
const T0 = 1_800_000_000_000;

function jwt(claims: Record<string, unknown>): string {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify(claims))}.firma`;
}

/** Access token de B que vence en `venceEn` (ms desde epoch). La etiqueta lo distingue de los demas. */
function accessDeB(etiqueta: string, venceEn: number): string {
  return jwt({ sub: B, session_id: "sesion-b", exp: Math.floor(venceEn / 1000), jti: etiqueta });
}

function cuentaB(accessToken: string, refreshToken = "refresh-b1"): Cuenta {
  return { userId: B, email: "lupe@correo.mx", nombre: "Tacos Lupe", username: "tacoslupe", foto: null, accessToken, refreshToken, ultimoUso: 1 };
}

function sesionNueva(accessToken: string, refreshToken: string): Session {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: 3600,
    user: { id: B, email: "lupe@correo.mx", app_metadata: {}, user_metadata: {}, aud: "authenticated", created_at: "" },
  };
}

const red = (): ResultadoProbar => ({ ok: false, clase: "red", error: new AuthRetryableFetchError("fetch failed", 0) });

interface Estado {
  ahora: number;
  /** Lo que contesta cuentaActiva; un Error hace que lance. */
  activa: string | null | Error;
  cambioEnCurso: boolean;
  guardarAcepta: boolean;
  candadoFalla: boolean;
}

interface Reporte {
  paso: string;
  error: unknown;
  nivel: "warning" | "error" | undefined;
}

/** Una respuesta de refrescar; recibe el reloj del momento de la llamada. */
type Respuesta = (ahora: number) => ResultadoProbar;

/**
 * Reloj, boveda, cuenta activa y auth falsos. El candado es el real
 * (crearCandado sin navigator.locks); `otraPestana` es ese mismo candado sin
 * registro, para simular una pestaña que lo tiene tomado.
 */
function escenario(inicial: Cuenta | null, opciones: Partial<Estado> = {}) {
  const estado: Estado = { ahora: T0, activa: A, cambioEnCurso: false, guardarAcepta: true, candadoFalla: false, ...opciones };
  const boveda = new Map<string, Cuenta>(inicial ? [[inicial.userId, inicial]] : []);
  const registro: string[] = [];
  const reportes: Reporte[] = [];
  const quitadas: string[] = [];
  const respuestas: Respuesta[] = [];
  const cuentas = { refrescar: 0, candado: 0, cuentaActiva: 0 };
  let siguiente = 2;
  const otraPestana = crearCandado({ locks: () => null, avisarSinLocks: () => {} });
  const candado: Candado = (userId, tarea) => {
    cuentas.candado += 1;
    if (estado.candadoFalla) return Promise.reject(new DOMException("documento inactivo", "InvalidStateError"));
    return otraPestana(userId, async () => {
      registro.push("candado:entra");
      try {
        return await tarea();
      } finally {
        registro.push("candado:sale");
      }
    });
  };
  const puerto: PuertoLlavero = {
    ahora: () => estado.ahora,
    leer: (userId) => boveda.get(userId) ?? null,
    guardarTokens(userId, tokens: Tokens) {
      registro.push(`guardar:${tokens.refreshToken}`);
      const cuenta = boveda.get(userId);
      if (!estado.guardarAcepta || !cuenta) return false;
      boveda.set(userId, { ...cuenta, ...tokens });
      return true;
    },
    quitar(userId) {
      quitadas.push(userId);
      boveda.delete(userId);
    },
    async cuentaActiva() {
      cuentas.cuentaActiva += 1;
      registro.push("cuentaActiva");
      if (estado.activa instanceof Error) throw estado.activa;
      return estado.activa;
    },
    cambioEnCurso: () => estado.cambioEnCurso,
    async refrescar(tokens) {
      cuentas.refrescar += 1;
      registro.push(`refrescar:${tokens.refreshToken}`);
      const respuesta = respuestas.shift();
      if (respuesta) return respuesta(estado.ahora);
      const n = siguiente++;
      return { ok: true, sesion: sesionNueva(accessDeB(`b${n}`, estado.ahora + 60 * MIN), `refresh-b${n}`) };
    },
    candado,
    reportar(paso, error, nivel) {
      reportes.push({ paso, error, nivel });
    },
  };
  return { llavero: crearLlavero(puerto), estado, boveda, registro, reportes, quitadas, respuestas, cuentas, otraPestana };
}

/** El token, o `estado:<x>` si el llavero lanzo SesionDeCuentaNoDisponible. Otro error se propaga. */
async function pedir(llavero: Llavero, userId: string, rechazado?: string): Promise<string> {
  try {
    return await llavero.token(userId, rechazado);
  } catch (error) {
    if (error instanceof SesionDeCuentaNoDisponible) return `estado:${error.estado}`;
    throw error;
  }
}

test("token fresco: lo devuelve sin red ni candado", async () => {
  // 5 min y 1 s por delante: por encima del umbral.
  const fresco = accessDeB("b1", T0 + 5 * MIN + 1_000);
  const esc = escenario(cuentaB(fresco));
  assert.equal(await esc.llavero.token(B), fresco);
  assert.equal(esc.cuentas.refrescar, 0);
  assert.equal(esc.cuentas.candado, 0);
  assert.equal(esc.cuentas.cuentaActiva, 0);
});

test("por vencer: refresca dentro del candado, guarda y devuelve el nuevo", async () => {
  // Justo 5 min: "5 min o menos" ya refresca.
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 5 * MIN)));
  const token = await esc.llavero.token(B);
  assert.equal(token, accessDeB("b2", T0 + 60 * MIN));
  assert.equal(esc.boveda.get(B)?.accessToken, token);
  assert.equal(esc.boveda.get(B)?.refreshToken, "refresh-b2");
  assert.deepEqual(esc.registro, ["candado:entra", "cuentaActiva", "refrescar:refresh-b1", "guardar:refresh-b2", "candado:sale"]);
});

test("un solo vuelo por pestaña", async () => {
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 2 * MIN)));
  const [uno, dos] = await Promise.all([esc.llavero.token(B), esc.llavero.token(B)]);
  assert.equal(esc.cuentas.refrescar, 1);
  // Un vuelo, no dos en fila: el segundo no hace cola en el candado ni vuelve a preguntar.
  assert.equal(esc.cuentas.candado, 1);
  assert.equal(esc.cuentas.cuentaActiva, 1);
  assert.equal(uno, dos);
  assert.equal(uno, esc.boveda.get(B)?.accessToken);
  // Terminado, el vuelo se olvida: cuando el nuevo esta por vencer hay otro.
  esc.estado.ahora = T0 + 56 * MIN;
  await esc.llavero.token(B);
  assert.equal(esc.cuentas.refrescar, 2);
});

test("otra pestaña ya refrescó: relee dentro del candado y no refresca", async () => {
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 2 * MIN)));
  const deOtraPestana = accessDeB("b9", T0 + 60 * MIN);
  let soltar: () => void = () => {};
  const detenida = new Promise<void>((r) => {
    soltar = r;
  });
  // La otra pestaña tiene el candado de B y rota sus tokens antes de soltarlo.
  const otra = esc.otraPestana(B, async () => {
    await detenida;
    esc.boveda.set(B, cuentaB(deOtraPestana, "refresh-b9"));
  });
  const pedido = esc.llavero.token(B);
  soltar();
  await otra;
  assert.equal(await pedido, deOtraPestana);
  assert.equal(esc.cuentas.refrescar, 0);
  assert.equal(esc.boveda.get(B)?.refreshToken, "refresh-b9");
});

test("nunca refresca la cuenta activa y lanza activa", async () => {
  // Le quedan 2 min, asi que aun vive; tampoco se devuelve.
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 2 * MIN)), { activa: B });
  assert.equal(await pedir(esc.llavero, B), "estado:activa");
  assert.equal(esc.cuentas.refrescar, 0);
  assert.equal(esc.cuentas.cuentaActiva, 1);
});

test("no refresca con un cambio en curso", async () => {
  const vivo = accessDeB("b1", T0 + 2 * MIN);
  const esc = escenario(cuentaB(vivo), { cambioEnCurso: true });
  // Aun vive: se usa el de la boveda.
  assert.equal(await esc.llavero.token(B), vivo);
  // Con 9 s ya no vale (menos que MARGEN_VIDA_MS): lanza en_cambio.
  esc.estado.ahora = T0 + 2 * MIN - 9_000;
  assert.equal(await pedir(esc.llavero, B), "estado:en_cambio");
  assert.equal(esc.cuentas.refrescar, 0);
  // Sin el cambio, la llamada siguiente refresca en el acto: en_cambio no puso espera.
  esc.estado.cambioEnCurso = false;
  const nuevo = await esc.llavero.token(B);
  assert.equal(esc.cuentas.refrescar, 1);
  assert.equal(nuevo, esc.boveda.get(B)?.accessToken);
  assert.notEqual(nuevo, vivo);
});

test("4xx: quita la cuenta, avisa vencida y lanza vencida", async () => {
  const yaUsado = (): ResultadoProbar => ({
    ok: false,
    clase: "credencial",
    error: new AuthApiError("Invalid Refresh Token: Already Used", 400, "refresh_token_already_used"),
  });
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 2 * MIN)));
  esc.respuestas.push(yaUsado);
  const avisos: Array<{ userId: string; nombre: string }> = [];
  const dejar = esc.llavero.suscribirVencidas((cuenta) => {
    avisos.push(cuenta);
    esc.registro.push("oyente");
  });
  assert.equal(await pedir(esc.llavero, B), "estado:vencida");
  assert.deepEqual(avisos, [{ userId: B, nombre: "Tacos Lupe" }]);
  assert.deepEqual(esc.quitadas, [B]);
  assert.equal(esc.boveda.has(B), false);
  // El aviso sale con el candado de B ya suelto.
  assert.deepEqual(esc.registro.slice(-2), ["candado:sale", "oyente"]);
  // Dado de baja, el oyente ya no recibe nada.
  dejar();
  esc.boveda.set(B, cuentaB(accessDeB("b1", T0 + 2 * MIN)));
  esc.respuestas.push(yaUsado);
  assert.equal(await pedir(esc.llavero, B), "estado:vencida");
  assert.equal(avisos.length, 1);
});

test("un oyente que lanza no cambia el vencida ni deja sin aviso a los demás", async () => {
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 2 * MIN)));
  esc.respuestas.push(() => ({ ok: false, clase: "credencial", error: new AuthApiError("Invalid Refresh Token", 400, "refresh_token_not_found") }));
  const avisos: string[] = [];
  esc.llavero.suscribirVencidas(() => {
    throw new Error("oyente roto");
  });
  esc.llavero.suscribirVencidas((cuenta) => avisos.push(cuenta.nombre));
  assert.equal(await pedir(esc.llavero, B), "estado:vencida");
  assert.deepEqual(avisos, ["Tacos Lupe"]);
  assert.deepEqual(
    esc.reportes.map((r) => [r.paso, r.nivel]),
    [["llavero_oyente_vencida", "warning"]],
  );
});

test("red, 5xx, 429 y tope conservan la cuenta y esperan 30 s, 1, 2 y 5 min", async () => {
  assert.deepEqual([...RETRASOS_REINTENTO_MS], [30_000, 60_000, 120_000, 300_000]);
  const vivo = accessDeB("b1", T0 + 4 * MIN);
  const esc = escenario(cuentaB(vivo));
  const sinVeredicto: unknown[] = [
    new AuthRetryableFetchError("fetch failed", 0),
    new AuthApiError("Internal Server Error", 500, undefined),
    new AuthApiError("Too Many Requests", 429, "over_request_rate_limit"),
    new DOMException("VICINO_AUTH_TIMEOUT", "TimeoutError"),
  ];
  for (const error of [...sinVeredicto, ...sinVeredicto]) esc.respuestas.push(() => ({ ok: false, clase: "red", error }));

  assert.equal(await pedir(esc.llavero, B), vivo);
  assert.equal(esc.cuentas.refrescar, 1);
  let desde = T0;
  // 30 s, 1, 2 y 5 min; despues el ultimo se repite.
  for (const [i, plazo] of [30_000, 60_000, 120_000, 300_000, 300_000].entries()) {
    esc.estado.ahora = desde + plazo - 1;
    await pedir(esc.llavero, B);
    assert.equal(esc.cuentas.refrescar, i + 1, `antes del plazo ${i + 1}`);
    esc.estado.ahora = desde + plazo;
    await pedir(esc.llavero, B);
    assert.equal(esc.cuentas.refrescar, i + 2, `al cumplirse el plazo ${i + 1}`);
    desde += plazo;
  }
  assert.deepEqual(esc.quitadas, []);
  assert.equal(esc.boveda.get(B)?.accessToken, vivo);
  assert.ok(esc.reportes.length > 0 && esc.reportes.every((r) => r.paso === "llavero_refrescar" && r.nivel === "warning"));
});

test("sin poder refrescar devuelve el token si aún vive y lanza sin_red si ya venció", async () => {
  const vivo = accessDeB("b1", T0 + 2 * MIN);
  const conVida = escenario(cuentaB(vivo));
  conVida.respuestas.push(red);
  assert.equal(await conVida.llavero.token(B), vivo);

  // 9 s de vida ya cuentan como vencido (MARGEN_VIDA_MS = 10 s).
  assert.equal(MARGEN_VIDA_MS, 10_000);
  const casiMuerto = escenario(cuentaB(accessDeB("b1", T0 + 9_000)));
  casiMuerto.respuestas.push(red);
  assert.equal(await pedir(casiMuerto.llavero, B), "estado:sin_red");

  // Durante la espera no hay red: el de la boveda mientras viva; despues, sin_red.
  const corto = accessDeB("b1", T0 + 25_000);
  const esc = escenario(cuentaB(corto));
  esc.respuestas.push(red);
  assert.equal(await esc.llavero.token(B), corto);
  esc.estado.ahora = T0 + 20_000;
  assert.equal(await pedir(esc.llavero, B), "estado:sin_red");
  assert.equal(esc.cuentas.refrescar, 1);
});

test("si la entrada no existe lanza fuera", async () => {
  const esc = escenario(null);
  const error = await esc.llavero.token(B).then(
    () => null,
    (e: unknown) => e,
  );
  assert.ok(error instanceof SesionDeCuentaNoDisponible);
  assert.equal(error.estado, "fuera");
  assert.equal(error.name, "SesionDeCuentaNoDisponible");
  // El mensaje puede acabar en Sentry: sin userId.
  assert.ok(!error.message.includes(B));
  assert.equal(esc.cuentas.candado, 0);
  assert.equal(esc.cuentas.refrescar, 0);
});

test("si cuentaActiva falla no refresca y espera como sin_red", async () => {
  const vivo = accessDeB("b1", T0 + 2 * MIN);
  const esc = escenario(cuentaB(vivo), { activa: new Error("tope") });
  assert.equal(await esc.llavero.token(B), vivo);
  assert.equal(esc.cuentas.refrescar, 0);
  assert.deepEqual(
    esc.reportes.map((r) => [r.paso, r.nivel]),
    [["llavero_cuenta_activa", "warning"]],
  );
  // La misma espera que sin_red: antes de 30 s ni siquiera se pregunta.
  esc.estado.activa = A;
  esc.estado.ahora = T0 + 30_000 - 1;
  assert.equal(await esc.llavero.token(B), vivo);
  assert.equal(esc.cuentas.cuentaActiva, 1);
  esc.estado.ahora = T0 + 30_000;
  const nuevo = await esc.llavero.token(B);
  assert.equal(esc.cuentas.cuentaActiva, 2);
  assert.equal(esc.cuentas.refrescar, 1);
  assert.equal(nuevo, esc.boveda.get(B)?.accessToken);
});

test("rechazado: refresca aunque no venza; si la bóveda ya trae otro, lo usa", async () => {
  const fresco = accessDeB("b1", T0 + 30 * MIN);
  const esc = escenario(cuentaB(fresco));
  // Sin rechazado, con 30 min de vida: ni red ni candado.
  assert.equal(await esc.llavero.token(B), fresco);
  assert.equal(esc.cuentas.candado, 0);
  // El servidor lo rechazo (reloj desfasado, sesion revocada): se fuerza el refresco.
  const nuevo = await esc.llavero.token(B, fresco);
  assert.equal(esc.cuentas.refrescar, 1);
  assert.notEqual(nuevo, fresco);
  assert.equal(nuevo, esc.boveda.get(B)?.accessToken);
  // Otra peticion que fallo con el mismo token viejo: la boveda ya trae otro y se usa tal cual.
  const candados = esc.cuentas.candado;
  assert.equal(await esc.llavero.token(B, fresco), nuevo);
  assert.equal(esc.cuentas.refrescar, 1);
  assert.equal(esc.cuentas.candado, candados);
});

test("guardarTokens falla: reporta, lanza fuera y no usa los tokens nuevos", async () => {
  const vivo = accessDeB("b1", T0 + 2 * MIN);
  const esc = escenario(cuentaB(vivo), { guardarAcepta: false });
  assert.equal(await pedir(esc.llavero, B), "estado:fuera");
  assert.equal(esc.cuentas.refrescar, 1);
  assert.equal(esc.boveda.get(B)?.accessToken, vivo);
  assert.deepEqual(
    esc.reportes.map((r) => [r.paso, r.nivel]),
    [["llavero_guardar_tokens", "warning"]],
  );
  // Lo que va a Sentry no lleva tokens ni userId.
  const reportado = esc.reportes[0]?.error;
  assert.ok(reportado instanceof Error);
  for (const prohibido of [B, vivo, "refresh-b1", "refresh-b2", accessDeB("b2", T0 + 60 * MIN)]) {
    assert.ok(!reportado.message.includes(prohibido));
  }
});

test("un éxito reinicia la espera", async () => {
  const esc = escenario(cuentaB(accessDeB("b1", T0 + 4 * MIN)));
  // El exito trae un token que ya nace por vencer (4 min), para volver a la red en el acto.
  const exitoCorto: Respuesta = (ahora) => ({ ok: true, sesion: sesionNueva(accessDeB("b2", ahora + 4 * MIN), "refresh-b2") });
  esc.respuestas.push(red, red, exitoCorto, red);
  await pedir(esc.llavero, B); // falla 1: espera 30 s
  esc.estado.ahora = T0 + 30_000;
  await pedir(esc.llavero, B); // falla 2: espera 1 min
  esc.estado.ahora = T0 + 90_000;
  assert.equal(await esc.llavero.token(B), accessDeB("b2", T0 + 90_000 + 4 * MIN));
  await pedir(esc.llavero, B); // falla 3, sin esperar: el exito borro la espera
  assert.equal(esc.cuentas.refrescar, 4);
  // Y la espera vuelve a empezar en 30 s, no en 2 min.
  esc.estado.ahora = T0 + 90_000 + 30_000 - 1;
  await pedir(esc.llavero, B);
  assert.equal(esc.cuentas.refrescar, 4);
  esc.estado.ahora = T0 + 90_000 + 30_000;
  await pedir(esc.llavero, B);
  assert.equal(esc.cuentas.refrescar, 5);
});

test("un reloj que salta hacia atrás no alarga la espera", async () => {
  // Vence 8 min antes de T0: en T0 ya murio, y 10 min antes le quedaban 2.
  const esc = escenario(cuentaB(accessDeB("b1", T0 - 8 * MIN)));
  esc.respuestas.push(red);
  assert.equal(await pedir(esc.llavero, B), "estado:sin_red"); // falla en T0: espera 30 s
  esc.estado.ahora = T0 - 10 * MIN; // el reloj se corrige 10 min hacia atras
  await pedir(esc.llavero, B);
  assert.equal(esc.cuentas.refrescar, 2);
});

test("rechazado sin poder refrescar: no devuelve el token que el servidor rechazó", async () => {
  const fresco = accessDeB("b1", T0 + 30 * MIN);
  const esc = escenario(cuentaB(fresco));
  esc.respuestas.push(red);
  assert.equal(await pedir(esc.llavero, B, fresco), "estado:sin_red");
  // En la espera tampoco: ni red ni el token rechazado.
  esc.estado.ahora = T0 + 1_000;
  assert.equal(await pedir(esc.llavero, B, fresco), "estado:sin_red");
  assert.equal(esc.cuentas.refrescar, 1);
  // Quien no lo vio rechazado (Realtime) sigue con el de la boveda mientras viva.
  assert.equal(await esc.llavero.token(B), fresco);
  // Con un cambio en curso, igual: lanza en_cambio en vez de devolverlo.
  esc.estado.ahora = T0 + 30_000;
  esc.estado.cambioEnCurso = true;
  assert.equal(await pedir(esc.llavero, B, fresco), "estado:en_cambio");
});

test("si el candado falla cuenta como sin_red: reporta, espera y usa el token si vive", async () => {
  const vivo = accessDeB("b1", T0 + 2 * MIN);
  const esc = escenario(cuentaB(vivo), { candadoFalla: true });
  assert.equal(await esc.llavero.token(B), vivo);
  assert.equal(esc.cuentas.refrescar, 0);
  assert.deepEqual(
    esc.reportes.map((r) => [r.paso, r.nivel]),
    [["llavero_inesperado", "warning"]],
  );
  esc.estado.ahora = T0 + 1_000;
  assert.equal(await esc.llavero.token(B), vivo);
  assert.equal(esc.cuentas.candado, 1);
});

test("una sesión renovada sin tokens no se guarda ni se devuelve", async () => {
  const vivo = accessDeB("b1", T0 + 2 * MIN);
  const esc = escenario(cuentaB(vivo));
  esc.respuestas.push(() => ({ ok: true, sesion: sesionNueva("", "") }));
  assert.equal(await esc.llavero.token(B), vivo);
  assert.ok(!esc.registro.some((r) => r.startsWith("guardar:")));
  assert.deepEqual(
    esc.reportes.map((r) => [r.paso, r.nivel]),
    [["llavero_refrescar", "warning"]],
  );
  assert.equal(esc.boveda.get(B)?.accessToken, vivo);
});
