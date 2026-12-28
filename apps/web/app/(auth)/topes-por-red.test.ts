/**
 * Entrar, registrarse y recuperar la contraseña desde una red que comparte mucha gente.
 *
 * En un tianguis, en una escuela o con datos móviles, muchas personas salen a internet
 * por la misma IP. Aquí van las acciones reales con los topes reales de
 * lib/rate-limit.ts; solo la cuenta, que lleva Upstash, vive en la prueba.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";

type Acciones = typeof import("./actions");
type Puerta = "entrar" | "registrarse" | "recuperar" | "cambiar" | "comprobar" | "reenviar";

const MINUTO = 60_000;
const VENTANA: Record<string, number> = { "15 m": 15 * MINUTO, "1 h": 60 * MINUTO };
// Rangos de documentación (RFC 5737): no son la IP de nadie.
const ESCUELA = "203.0.113.7";
const OTRA_RED = "198.51.100.4";
const ANA = "ana@example.invalid";
const BETO = "beto@example.invalid";
const SITIO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

interface Opciones {
  /** Sin las llaves de Upstash no se arma ningún tope. */
  llaves?: boolean;
  /** Lo que contesta Upstash en vez de contar. */
  contador?: (cubeta: string) => Promise<object>;
  /** Lo que contesta Redis al reservar el registro. */
  reservar?: () => Promise<unknown>;
  /** Lo que contesta la base al preguntar si el correo ya tiene cuenta. */
  buscarCorreo?: () => Promise<unknown>;
}

/** Las acciones reales, con Upstash, Supabase y el reloj en manos de la prueba. */
async function abrir(t: TestContext, { llaves = true, contador, reservar, buscarCorreo }: Opciones = {}) {
  process.env.UPSTASH_REDIS_REST_URL = llaves ? "https://sintetico.invalid" : "";
  process.env.UPSTASH_REDIS_REST_TOKEN = llaves ? "sintetico" : "";

  const cuentas = new Map<string, number>();
  /** Cuenta por prefijo y cubeta, de cero en cada ventana. `reset`, como en el SDK, es cuándo acaba. */
  class Ratelimit {
    readonly opciones: { prefix: string; limiter: { tope: number; dura: number } };
    constructor(opciones: Ratelimit["opciones"]) {
      this.opciones = opciones;
    }
    static slidingWindow(tope: number, ventana: string) {
      return { tope, dura: VENTANA[ventana] };
    }
    static tokenBucket(_cadaVez: number, ventana: string, tope: number) {
      return { tope, dura: VENTANA[ventana] };
    }
    async limit(cubeta: string, { rate = 1 }: { rate?: number } = {}) {
      if (contador) return contador(cubeta);
      const { prefix, limiter: { tope, dura } } = this.opciones;
      const ventana = Math.floor(Date.now() / dura);
      const clave = `${prefix}:${cubeta}:${ventana}`;
      const van = cuentas.get(clave) ?? 0;
      if (van < tope) cuentas.set(clave, van + rate);
      return { success: van < tope, reset: (ventana + 1) * dura };
    }
  }

  let red = ESCUELA;
  let llegaron = 0;
  const llega = (respuesta: object) => async () => {
    llegaron += 1;
    return respuesta;
  };
  const supabase = {
    auth: {
      signInWithPassword: llega({ error: null }),
      signUp: llega({ data: { user: { identities: [{}] }, session: null }, error: null }),
      resetPasswordForEmail: llega({ error: null }),
      updateUser: llega({ error: null }),
      verifyOtp: llega({ data: { session: {} }, error: null }),
      resend: llega({ error: null }),
    },
  };
  const sentry = sentryEspia();
  const acciones = await cargarReal<Acciones>("app/(auth)/actions.ts", {
    stubs: {
      "@upstash/ratelimit": { Ratelimit },
      "@upstash/redis": { Redis: { fromEnv: () => ({ set: reservar ?? (async () => "OK"), eval: async () => 1 }) } },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => supabase },
      "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: buscarCorreo ?? (async () => ({ data: false, error: null })) }) },
      "@/lib/session-auth": { usuarioOInvitado: async () => null, usuarioEnRecuperacion: async () => ({}) },
      "next/headers": { headers: async () => new Headers({ "x-forwarded-for": red }), cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: (destino: string) => assert.fail(`redirigió a ${destino}`) },
    },
  });
  const puertas = {
    entrar: (correo: string) => acciones.signInWithPassword(correo, "una-de-prueba"),
    registrarse: (correo: string) => acciones.signUp(correo, "una-de-prueba", "Ana"),
    recuperar: (correo: string) => acciones.requestPasswordReset(correo, `${SITIO}/auth/callback-server`),
    cambiar: () => acciones.cambiarPasswordRecuperada("una-de-prueba", "/"),
    comprobar: (correo: string) => acciones.verificarCodigo(correo, "123456"),
    reenviar: (correo: string) => acciones.reenviarCodigo(correo),
  } satisfies Record<Puerta, (correo: string) => Promise<object>>;

  // En punto: acaban de empezar una ventana de 15 minutos y otra de una hora.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 18) });
  return {
    puertas,
    cuentas,
    avisos: sentry.captureMessage.llamadas,
    /** Si ese intento, desde esa red, llega a Supabase o se queda en un tope. */
    async pasa(puerta: Puerta, correo: string, desde = ESCUELA) {
      red = desde;
      const antes = llegaron;
      await puertas[puerta](correo);
      return llegaron > antes;
    },
  };
}

// Cuántas veces caben, y cada cuántos minutos.
const POR_RED: Array<[Puerta, number, number]> = [
  ["entrar", 40, 15],
  ["registrarse", 30, 15],
  ["recuperar", 20, 15],
  ["cambiar", 20, 15],
  ["comprobar", 90, 15],
  ["reenviar", 40, 60],
];
const POR_CORREO: Array<[Puerta, number, number]> = [
  ["registrarse", 5, 15],
  ["recuperar", 5, 60],
  ["comprobar", 10, 15],
  ["reenviar", 5, 60],
];

for (const [puerta, tope, minutos] of POR_RED) {
  test(`${puerta}: caben ${tope} personas de una misma red cada ${minutos} minutos, y otra red no lo nota`, async (t) => {
    const { pasa } = await abrir(t);
    for (let n = 1; n <= tope; n += 1) assert.ok(await pasa(puerta, `persona${n}@example.invalid`), `la número ${n}`);
    assert.equal(await pasa(puerta, "una-mas@example.invalid"), false);
    assert.ok(await pasa(puerta, "una-mas@example.invalid", OTRA_RED));
    t.mock.timers.tick(minutos * MINUTO);
    assert.ok(await pasa(puerta, "una-mas@example.invalid"));
  });
}

for (const [puerta, tope, minutos] of POR_CORREO) {
  test(`${puerta}: un mismo correo cabe ${tope} veces cada ${minutos} minutos, venga de donde venga`, async (t) => {
    const { pasa } = await abrir(t);
    for (let n = 1; n <= tope; n += 1) {
      assert.ok(await pasa(puerta, n % 2 ? ANA : ` ${ANA.toUpperCase()} `, `203.0.113.${n}`), `la número ${n}`);
    }
    assert.equal(await pasa(puerta, ANA, OTRA_RED), false);
    assert.ok(await pasa(puerta, BETO, OTRA_RED), "el de otra persona sí");
    t.mock.timers.tick(minutos * MINUTO);
    assert.ok(await pasa(puerta, ANA, OTRA_RED));
  });
}

test("entrar: cinco intentos por cuenta en cada red, y quien insiste no deja fuera a nadie más", async (t) => {
  const { pasa } = await abrir(t);
  for (let n = 1; n <= 5; n += 1) assert.ok(await pasa("entrar", ANA), `la número ${n}`);
  // Más veces de las que caben en toda la red.
  for (let n = 1; n <= 50; n += 1) assert.equal(await pasa("entrar", ANA), false);
  assert.ok(await pasa("entrar", BETO), "otra persona de la misma red");
  assert.ok(await pasa("entrar", ANA, OTRA_RED), "la misma cuenta desde otra red");
});

test("ninguna cuenta se llama con el correo de alguien", async (t) => {
  const { puertas, cuentas } = await abrir(t);
  for (const tocar of Object.values(puertas)) await tocar(ANA);
  assert.equal(cuentas.size, 10, "dos por puerta, y «cambiar» comparte la de su red con «recuperar»");
  for (const clave of cuentas.keys()) assert.ok(!clave.includes("@"), clave);
});

test("registrarse: leer que un correo ya tiene cuenta cabe cinco veces por red, y después esa red espera", async (t) => {
  const { puertas, pasa } = await abrir(t, { buscarCorreo: async () => ({ data: true, error: null }) });
  const estados: string[] = [];
  for (let i = 0; i < 6; i++) estados.push((await puertas.registrarse(`vecino${i}@example.invalid`)).estado);
  assert.deepEqual(estados, ["existente", "existente", "existente", "existente", "existente", "error"]);

  await pasa("registrarse", ANA, OTRA_RED);
  assert.equal((await puertas.registrarse(BETO)).estado, "existente");
});

test("registrarse: lo que está mal escrito no gasta cupo", async (t) => {
  const { puertas, cuentas, pasa } = await abrir(t);
  for (let n = 1; n <= 40; n += 1) assert.equal((await puertas.registrarse("no-es-un-correo")).invalidInput, true);
  assert.equal(cuentas.size, 0);
  assert.ok(await pasa("registrarse", ANA));
});

for (const [faltan, dicho] of [[6.2 * MINUTO, "7 minutos"], [MINUTO, "1 minuto"], [5_000, "1 minuto"]] as const) {
  test(`al tope se lee cuánto falta, en minutos y hacia arriba: ${faltan / 1000} s son ${dicho}`, async (t) => {
    const reset = () => Date.now() + faltan;
    const { puertas } = await abrir(t, { contador: async () => ({ success: false, reset: reset() }) });
    const error = `Demasiados intentos. Espera ${dicho} e intenta de nuevo.`;
    assert.deepEqual(await puertas.entrar(ANA), { error });
    assert.deepEqual(await puertas.registrarse(ANA), { estado: "error", error });
    assert.deepEqual(await puertas.recuperar(ANA), { error });
    assert.deepEqual(await puertas.cambiar(), { error });
    assert.deepEqual(await puertas.comprobar(ANA), {
      ok: false, motivo: "limite", mensaje: `Demasiados intentos con este correo. Espera ${dicho} y pide un código nuevo.`,
    });
    // `segundos` pone el reloj de «Puedes pedir otro en…».
    assert.deepEqual(await puertas.reenviar(ANA), {
      ok: false, motivo: "limite", segundos: faltan / 1000,
      mensaje: `Has solicitado varios códigos para este correo. Espera ${dicho} o escríbenos.`,
    });
  });
}

test("los códigos también lo dicen cuando el tope es el de la red", async (t) => {
  const { puertas } = await abrir(t, {
    contador: async (cubeta) => ({ success: !cubeta.includes(ESCUELA), reset: Date.now() + 9 * MINUTO }),
  });
  assert.deepEqual(await puertas.comprobar(ANA), { ok: false, motivo: "limite", mensaje: "Demasiados intentos. Espera 9 minutos." });
  assert.deepEqual(await puertas.reenviar(ANA), {
    ok: false, motivo: "limite", mensaje: "Demasiadas solicitudes. Espera 9 minutos.", segundos: 540,
  });
});

test("si el contador no dice cuánto falta, queda el texto de siempre", async (t) => {
  const { puertas } = await abrir(t, { contador: async () => ({ success: false }) });
  const error = "Demasiadas solicitudes. Espera un momento e intenta de nuevo.";
  assert.deepEqual(await puertas.entrar(ANA), { error });
  assert.deepEqual(await puertas.registrarse(ANA), { estado: "error", error });
  assert.deepEqual(await puertas.recuperar(ANA), { error });
  assert.match(JSON.stringify(await puertas.comprobar(ANA)), /Espera unos minutos y pide un código nuevo\./);
  assert.match(JSON.stringify(await puertas.reenviar(ANA)), /Espera una hora o escríbenos\./);
});

const CAE = () => Promise.reject(new Error(`fetch failed ${ANA} ${ESCUELA}`));
const AVERIAS: Array<[string, "contador" | "reserva" | "correo", Opciones]> = [
  ["faltan las llaves del contador", "contador", { llaves: false }],
  ["el contador falla", "contador", { contador: CAE }],
  ["el contador no contesta a tiempo", "contador", { contador: async () => ({ success: true, reason: "timeout" }) }],
  ["la reserva falla", "reserva", { reservar: CAE }],
  ["la base falla al buscar el correo", "correo", { buscarCorreo: async () => ({ data: null, error: { message: ANA } }) }],
  ["la base no dice si el correo existe", "correo", { buscarCorreo: async () => ({ data: null, error: null }) }],
  ["la base no contesta", "correo", { buscarCorreo: CAE }],
];

for (const [caso, pieza, opciones] of AVERIAS) {
  test(`registrarse: si ${caso}, se cierra y nos enteramos, sin nada de la persona`, async (t) => {
    const { pasa, puertas, avisos } = await abrir(t, opciones);
    // Tres personas seguidas: una avería la sufre todo el mundo, y cada aviso gasta cuota de Sentry.
    for (const correo of [ANA, BETO, "caro@example.invalid"]) assert.equal(await pasa("registrarse", correo), false);
    assert.match((await puertas.registrarse(ANA)).error ?? "", /^No pudimos comprobar el correo/);
    assert.deepEqual(avisos, [[
      `[signUp] El registro con correo no pudo seguir: ${pieza}`,
      { level: "error", fingerprint: ["registro-detenido", pieza], tags: { action: "signUp", pieza } },
    ]]);
    // Si sigue así, se vuelve a decir.
    t.mock.timers.tick(11 * MINUTO);
    await puertas.registrarse(ANA);
    assert.equal(avisos.length, 2);
  });
}

test("registrarse: si la reserva se vence esperando a la base, también nos enteramos", async (t) => {
  const { pasa, avisos } = await abrir(t, {
    buscarCorreo: async () => {
      t.mock.timers.tick(MINUTO);
      return { data: false, error: null };
    },
  });
  assert.equal(await pasa("registrarse", ANA), false);
  assert.deepEqual(avisos.map(([, contexto]) => contexto?.tags), [{ action: "signUp", pieza: "reserva" }]);
});

test("registrarse: llegar al tope o tocar dos veces «Crear cuenta» no es una avería", async (t) => {
  // Redis contesta null cuando la reserva ya la tiene el primer toque.
  const doble = await abrir(t, { reservar: async () => null });
  assert.equal(await doble.pasa("registrarse", ANA), false);
  assert.match((await doble.puertas.registrarse(ANA)).error ?? "", /^No pudimos comprobar el correo ahora/);
  assert.deepEqual(doble.avisos, []);

  t.mock.timers.reset();
  const lleno = await abrir(t, { contador: async () => ({ success: false, reset: Date.now() + MINUTO }) });
  assert.equal(await lleno.pasa("registrarse", ANA), false);
  assert.deepEqual(lleno.avisos, []);
});
