/**
 * Borrar la cuenta pide confirmar quien eres, y lo decide el servidor.
 *
 * Se carga la ruta REAL. Solo se sustituyen Next, Sentry, el freno, los dos
 * clientes de Supabase (el de la sesion del navegador y el que comprueba la
 * contraseña o el codigo aparte) y la llamada a la Edge Function.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NextResponse } from "next/server";
import { cargarReal, espia, sentryEspia } from "../../../../lib/pruebas/cargar-real";

type RouteModule = typeof import("./route");

const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";
const CORREO = "ana@example.invalid";

const base64url = (texto: string): string => Buffer.from(texto, "utf8").toString("base64url");
const tokenDeHace = (segundos: number, quien = "sesion"): string => {
  const amr = [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - segundos }];
  return `${base64url("{}")}.${base64url(JSON.stringify({ quien, amr }))}.firma`;
};
const RECIENTE = tokenDeHace(60);
const VIEJA = tokenDeHace(3600);
const COMPROBADA = tokenDeHace(1, "aparte");

interface Opciones {
  token?: string;
  sinSesion?: boolean;
  proveedores?: string[];
  correo?: string;
  /** Lo que contesta Auth al comprobar la contraseña o el codigo. */
  comprobacion?: { usuario?: string; error?: { code?: string; status?: number; message?: string } };
  /** El fallo de Auth al cerrar la identificacion aparte. */
  falloAlCerrar?: Error;
  frenos?: string[];
  /** El tope de intentos no esta o no contesta. */
  sinFreno?: boolean;
  funcion?: { status: number; cuerpo: Record<string, unknown> };
  /**
   * Las cuentas de Instagram y Messenger de quien se va, o el fallo al leerlas. Sin esto, esa bandeja esta apagada. Sin
   * `origen`, las conecto el equipo. Lo de las que conecto su tienda, con la base y las llaves de verdad, va en
   * scripts/test-soltar-mis-redes.ts.
   */
  canales?: { pagina_id: string; plataforma?: string; origen?: string; conexion?: string }[] | Error;
  /** Su WhatsApp, que esta en otra tabla. Igual: sin esto, la bandeja de WhatsApp esta apagada. */
  numeros?: { waba_id: string; origen?: string; conexion?: string }[] | Error;
  /** Meta no quiere quitar los avisos. */
  metaRechaza?: true;
  /** La funcion que borra no llega a contestar: no se sabe si borro. */
  sinRespuesta?: true;
}

async function preparar(opciones: Opciones = {}) {
  const sentry = { ...sentryEspia(), flush: espia<[number]>() };
  const s = {
    sentry,
    comprobado: [] as unknown[],
    cierresAparte: [] as unknown[],
    cierresDeSesion: 0,
    baja: [] as { url: string; autorizacion: string | null; cuerpo: unknown }[],
    frenos: [] as string[],
    /** Lo que se le pide a Meta, y cuantas bajas iban entonces. */
    aMeta: [] as string[],
    /** Las que conecto su tienda, segun se van preparando y pidiendo. */
    deLaTienda: [] as unknown[],
    lecturasDeCanales: [] as unknown[],
  };
  const despues: Array<() => unknown> = [];
  const { canales, numeros } = opciones;
  const usuario = {
    id: ANA,
    email: opciones.correo ?? CORREO,
    app_metadata: { providers: opciones.proveedores ?? ["email"] },
  };
  const session = { access_token: opciones.token ?? VIEJA, user: { id: ANA } };
  const comprobar = async (como: string, datos: unknown) => {
    s.comprobado.push([como, datos]);
    const { error, usuario: quien = ANA } = opciones.comprobacion ?? {};
    return error
      ? { data: { user: null, session: null }, error: { name: "AuthApiError", ...error } }
      : { data: { user: { id: quien }, session: { access_token: COMPROBADA } }, error: null };
  };
  const ruta = await cargarReal<RouteModule>("app/api/account/delete/route.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/server": { NextResponse, after: (tarea: () => unknown) => { despues.push(tarea); } },
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: canales !== undefined },
      "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: numeros !== undefined },
      "@/lib/redes/config": { configuracionMeta: () => ({ token: "TOKEN" }) },
      "@/lib/redes/graph": {
        clienteDePagina: async () => ({ ok: true, cliente: {} }),
        quitarSuscripcion: async (_cliente: unknown, pagina: string) => {
          s.aMeta.push(`${pagina} tras ${s.baja.length} baja`);
          return opciones.metaRechaza ? { ok: false, codigo: 190, detalle: "sintetico" } : { ok: true };
        },
      },
      "@/lib/redes/apagar-avisos": {
        prepararApagado: async ({ pagina_id }: { pagina_id: string }, red: string, tienda: string) => {
          s.deLaTienda.push(["se prepara", pagina_id, red, tienda, s.baja.length]);
          return async () => { s.deLaTienda.push(["se pide", pagina_id, s.baja.length]); return true; };
        },
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          from: (tabla: string) => ({
            select: (columnas: string) => ({
              eq: (columna: string, valor: string) => ({
                throwOnError: async () => {
                  s.lecturasDeCanales.push([tabla, columnas, columna, valor, s.baja.length === 0 ? "antes de borrar" : "tarde"]);
                  const filas = (tabla === "canales_whatsapp" ? numeros : canales) ?? [];
                  if (filas instanceof Error) throw filas;
                  return { data: filas, error: null };
                },
              }),
            }),
          }),
          auth: {
            getUser: async () => opciones.sinSesion
              ? { data: { user: null }, error: { message: "Auth session missing!" } }
              : { data: { user: usuario }, error: null },
            getSession: async () => ({ data: { session }, error: null }),
            signOut: async () => { s.cierresDeSesion += 1; return { error: null }; },
          },
        }),
      },
      "@supabase/supabase-js": {
        createClient: (_url: string, _llave: string, ajustes: { auth: { persistSession: boolean } }) => {
          assert.equal(ajustes.auth.persistSession, false, "no debe guardar la sesion de la comprobacion");
          return {
            auth: {
              signInWithPassword: (datos: unknown) => comprobar("contraseña", datos),
              verifyOtp: (datos: unknown) => comprobar("codigo", datos),
              signOut: async (alcance: unknown) => { s.cierresAparte.push(alcance); return { error: opciones.falloAlCerrar ?? null }; },
            },
          };
        },
      },
      "@/lib/rate-limit": {
        writeRateLimit: "escrituras",
        authRateLimit: "contraseña",
        otpVerifyRateLimit: "codigo",
        check: async (freno: string, quien: string) => {
          s.frenos.push(`${freno}|${quien}`);
          return { success: !opciones.frenos?.includes(freno) };
        },
        checkStrict: async (freno: string, quien: string) => {
          s.frenos.push(`${freno}|${quien}`);
          if (opciones.sinFreno) return "sin_freno";
          return opciones.frenos?.includes(freno) ? "tope" : "pasa";
        },
      },
    },
    globales: {
      fetch: async (url: string, init: RequestInit) => {
        s.baja.push({ url, autorizacion: new Headers(init.headers).get("authorization"), cuerpo: init.body ?? null });
        if (opciones.sinRespuesta) throw new TypeError("fetch failed");
        const { status, cuerpo } = opciones.funcion ?? { status: 200, cuerpo: { success: true } };
        return new Response(JSON.stringify(cuerpo), { status });
      },
    },
  });
  const pedir = async (cuerpo: Record<string, unknown> = {}) => {
    const respuesta = await ruta.POST(new Request("https://vicinomarket.test/api/account/delete", {
      method: "POST",
      body: JSON.stringify({ confirmText: "ELIMINAR", userId: ANA, ...cuerpo }),
    }));
    const antesDeResponder = s.aMeta.length;
    for (const tarea of despues.splice(0)) await tarea();
    assert.equal(antesDeResponder, 0, "la respuesta no espera a Meta");
    return { status: respuesta.status, cuerpo: (await respuesta.json()) as Record<string, unknown> };
  };
  return { s, pedir };
}

const nadaBorrado = (s: { baja: unknown[]; cierresDeSesion: number }): void => {
  assert.deepEqual(s.baja, [], "no debe llamar a la funcion que borra");
  assert.equal(s.cierresDeSesion, 0, "la sesion del navegador sigue abierta");
};

test("quien entró hace un minuto borra sin que se le pida nada más", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE });
  assert.equal((await pedir()).status, 200);
  assert.deepEqual(s.baja.map((b) => b.autorizacion), [`Bearer ${RECIENTE}`]);
  assert.deepEqual(s.comprobado, []);
  assert.equal(s.cierresDeSesion, 1);
});

test("con una sesión vieja no se borra: se dice cómo confirmar", async () => {
  const { s, pedir } = await preparar({ proveedores: ["email", "google"] });
  const { status, cuerpo } = await pedir();
  assert.equal(status, 403);
  assert.equal(cuerpo.code, "identidad_requerida");
  assert.match(String(cuerpo.error), /recarga la página/i, "una pestaña abierta de antes solo sabe enseñar este texto");
  assert.deepEqual(cuerpo.metodos, { contrasena: true, proveedores: ["google"], correo: CORREO, correoOculto: false });
  nadaBorrado(s);
  assert.deepEqual(s.sentry.captureException.llamadas, [], "pedir identificarse no es un error");
});

test("con la contraseña correcta se borra con la identificación nueva", async () => {
  const { s, pedir } = await preparar();
  assert.equal((await pedir({ contrasena: "la-de-ana" })).status, 200);
  assert.deepEqual(s.comprobado, [["contraseña", { email: CORREO, password: "la-de-ana" }]]);
  assert.deepEqual(s.baja, [{
    url: `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/delete-account`,
    autorizacion: `Bearer ${COMPROBADA}`,
    cuerpo: null,
  }]);
});

test("con el código correcto se borra con la identificación nueva", async () => {
  const { s, pedir } = await preparar({ proveedores: ["google"] });
  assert.equal((await pedir({ codigo: "135790" })).status, 200);
  assert.deepEqual(s.comprobado, [["codigo", { email: CORREO, token: "135790", type: "email" }]]);
  assert.deepEqual(s.baja.map((b) => b.autorizacion), [`Bearer ${COMPROBADA}`]);
});

for (const [nombre, credencial, code] of [
  ["contraseña equivocada", { contrasena: "otra" }, "invalid_credentials"],
  ["código equivocado o vencido", { codigo: "000000" }, "otp_expired"],
] as const) {
  test(`${nombre}: 403 y no se borra nada`, async () => {
    const { s, pedir } = await preparar({ comprobacion: { error: { code, status: 400 } } });
    const { status, cuerpo } = await pedir(credencial);
    assert.equal(status, 403);
    assert.equal(cuerpo.code, "identidad_incorrecta");
    nadaBorrado(s);
    assert.deepEqual(s.sentry.captureException.llamadas, [], "equivocarse no es un error de la app");
  });
}

test("una contraseña equivocada no pasa aunque la sesión sea reciente", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE, comprobacion: { error: { code: "invalid_credentials", status: 400 } } });
  assert.equal((await pedir({ contrasena: "otra" })).status, 403);
  nadaBorrado(s);
});

test("si la comprobación contesta con otra cuenta, no se borra ninguna", async () => {
  const { s, pedir } = await preparar({ comprobacion: { usuario: BETO } });
  assert.equal((await pedir({ contrasena: "x" })).status, 403);
  nadaBorrado(s);
  assert.deepEqual(s.cierresAparte, [{ scope: "local" }]);
});

test("si la sesión ya es de otra cuenta que la de la pantalla, no se borra ninguna", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE });
  const { status, cuerpo } = await pedir({ userId: BETO });
  assert.equal(status, 409);
  assert.equal(cuerpo.code, "cuenta_distinta");
  nadaBorrado(s);
});

for (const [credencial, freno] of [
  [{ contrasena: "x" }, "contraseña"],
  [{ codigo: "123456" }, "codigo"],
] as const) {
  test(`los intentos de ${freno} se cuentan por cuenta y tienen tope`, async () => {
    const { s, pedir } = await preparar({ frenos: [freno] });
    const { status, cuerpo } = await pedir(credencial);
    assert.equal(status, 429);
    assert.equal(cuerpo.code, "limite");
    assert.ok(s.frenos.includes(`${freno}|baja:${ANA}`));
    assert.deepEqual(s.comprobado, [], "pasado el tope no se pregunta a Auth");
    nadaBorrado(s);
  });
}

for (const [nombre, credencial] of [
  ["la contraseña", { contrasena: "la-de-ana" }],
  ["el código", { codigo: "135790" }],
] as const) {
  test(`si el tope de intentos no contesta, no se prueba ${nombre} ni se borra nada`, async () => {
    const { s, pedir } = await preparar({ sinFreno: true });
    const { status, cuerpo } = await pedir(credencial);
    assert.equal(status, 503);
    assert.equal(cuerpo.code, "identidad_no_disponible");
    // Quien solo tiene contraseña no tiene otra forma: volver a entrar si le sirve (prueba de abajo).
    assert.match(String(cuerpo.error), /cierra sesión, vuelve a entrar y elimina tu cuenta/);
    assert.deepEqual(s.comprobado, [], "sin tope no se pregunta a Auth");
    nadaBorrado(s);
    assert.equal(s.sentry.captureException.llamadas.length, 1);
  });
}

test("aunque el tope de intentos no conteste, quien acaba de entrar puede borrar", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE, sinFreno: true });
  assert.equal((await pedir()).status, 200);
  assert.equal(s.baja.length, 1);
});

test("si Auth no contesta, se dice, se registra y no se borra", async () => {
  const { s, pedir } = await preparar({ comprobacion: { error: { status: 503, message: "upstream" } } });
  const { status, cuerpo } = await pedir({ contrasena: "la-de-ana" });
  assert.equal(status, 503);
  assert.equal(cuerpo.code, "identidad_no_disponible");
  // Volver a entrar usa lo mismo que no contesta: si sale, se queda fuera.
  assert.doesNotMatch(String(cuerpo.error), /cierra sesión/);
  nadaBorrado(s);
  assert.equal(s.sentry.captureException.llamadas.length, 1);
  assert.ok(!JSON.stringify(s.sentry.captureException.llamadas).includes("la-de-ana"), "la contraseña no va a Sentry");
});

test("si la cuenta no se pudo borrar, la identificación aparte se cierra y la sesión sigue", async () => {
  for (const funcion of [
    { status: 409, cuerpo: { code: "cuenta_con_ordenes" } },
    { status: 409, cuerpo: { code: "last_admin" } },
    { status: 500, cuerpo: { error: "Failed to delete user data" } },
  ]) {
    const { s, pedir } = await preparar({ funcion });
    assert.equal((await pedir({ contrasena: "la-de-ana" })).status, funcion.status);
    assert.deepEqual(s.cierresAparte, [{ scope: "local" }]);
    assert.equal(s.cierresDeSesion, 0);
  }
});

test("si la cuenta se queda a medio borrar, se dice cómo terminar y se cierra la sesión", async () => {
  for (const cuerpo of [
    { code: "auth_delete_failed", error: "Datos eliminados, pero falló la baja en autenticación. Contacta a soporte." },
    // La función de antes no mandaba `code`.
    { error: "Datos eliminados, pero falló la baja en autenticación. Contacta a soporte." },
  ]) {
    const { s, pedir } = await preparar({ token: RECIENTE, funcion: { status: 500, cuerpo } });
    const respuesta = await pedir();
    assert.equal(respuesta.status, 500);
    assert.match(String(respuesta.cuerpo.error), /vuelve a iniciar sesión/i);
    assert.match(String(respuesta.cuerpo.error), /si vuelve a pasar.*admin@vicinomarket\.com/i);
    assert.equal(s.cierresDeSesion, 1);
    assert.equal(s.sentry.captureException.llamadas.length, 1);
  }
});

test("si la identificación aparte no se puede cerrar, se registra y la respuesta no cambia", async () => {
  const falloAlCerrar = new Error("Auth no contesta");
  const { s, pedir } = await preparar({ falloAlCerrar, funcion: { status: 409, cuerpo: { code: "cuenta_con_ordenes" } } });
  const { status, cuerpo } = await pedir({ contrasena: "la-de-ana" });
  assert.equal(status, 409);
  assert.equal(cuerpo.code, "cuenta_con_ordenes");
  assert.deepEqual(s.sentry.captureException.llamadas.map(([error]) => error), [falloAlCerrar]);
});

test("si la función pide identificarse, la app contesta lo mismo que cuando lo pide ella", async () => {
  const { s, pedir } = await preparar({
    token: RECIENTE,
    funcion: { status: 403, cuerpo: { code: "identidad_requerida", error: "x" } },
  });
  const { status, cuerpo } = await pedir();
  assert.equal(status, 403);
  assert.equal(cuerpo.code, "identidad_requerida");
  assert.ok(cuerpo.metodos);
  assert.deepEqual(s.sentry.captureException.llamadas, []);
  assert.equal(s.cierresDeSesion, 0);
});

test("sin la palabra, sin sesión o con datos que no cuadran no se hace nada", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE });
  for (const cuerpo of [
    { confirmText: "eliminar" },
    { confirmText: undefined },
    { codigo: "12345" },
    { codigo: 123456 },
    { contrasena: "" },
    { contrasena: "a".repeat(1001) },
    { userId: "no-es-un-id" },
    { contrasena: "x", codigo: "123456" },
  ]) {
    assert.equal((await pedir(cuerpo)).status, 400, JSON.stringify(cuerpo).slice(0, 60));
  }
  nadaBorrado(s);
  assert.deepEqual(s.comprobado, []);

  const invitada = await preparar({ sinSesion: true });
  assert.equal((await invitada.pedir()).status, 401);
  nadaBorrado(invitada.s);
});

const PAGINA = "100200300400500";
const OTRA_PAGINA = "100200300400999";
const WABA = "600000000000006";
const SE_LEEN = ["canales_meta", "canales_whatsapp"].map((tabla) => [tabla, "*", "negocio_id", ANA, "antes de borrar"]);

test("al borrar la cuenta, Meta deja de avisar de sus páginas: una vez por página y ya con los datos borrados", async () => {
  const { s, pedir } = await preparar({
    token: RECIENTE, canales: [{ pagina_id: PAGINA }, { pagina_id: PAGINA }, { pagina_id: OTRA_PAGINA }],
  });
  assert.equal((await pedir()).status, 200);
  assert.deepEqual(s.lecturasDeCanales, SE_LEEN);
  assert.deepEqual(s.aMeta, [`${PAGINA} tras 1 baja`, `${OTRA_PAGINA} tras 1 baja`]);
  assert.deepEqual([s.sentry.captureException.llamadas, s.sentry.captureMessage.llamadas], [[], []]);
});

test("con el token de VICINO solo se piden las que conectó el equipo; las de la tienda van aparte, y la misma página no se pide dos veces", async () => {
  const { s, pedir } = await preparar({
    token: RECIENTE,
    canales: [
      { pagina_id: PAGINA, plataforma: "instagram", origen: "equipo" },
      { pagina_id: PAGINA, plataforma: "messenger", origen: "vendedor", conexion: "bien" },
      { pagina_id: OTRA_PAGINA, plataforma: "instagram", origen: "vendedor", conexion: "bien" },
      { pagina_id: "100200300400777", plataforma: "messenger", origen: "vendedor", conexion: "desconectada" },
    ],
  });
  assert.equal((await pedir()).status, 200);
  assert.deepEqual(s.aMeta, [`${PAGINA} tras 1 baja`]);
  assert.deepEqual(s.deLaTienda, [["se prepara", OTRA_PAGINA, "instagram", ANA, 0], ["se pide", OTRA_PAGINA, 1]]);
  assert.deepEqual(s.lecturasDeCanales, SE_LEEN);
});

test("de su WhatsApp se piden los avisos solo si lo conectó su tienda y no lo había soltado; el del equipo no se toca", async () => {
  for (const [numero, sePide] of [
    [{ waba_id: WABA, origen: "vendedor", conexion: "bien" }, true],
    [{ waba_id: WABA, origen: "vendedor", conexion: "desconectada" }, false],
    [{ waba_id: WABA, origen: "equipo", conexion: "bien" }, false],
    [{ waba_id: WABA }, false],
  ] as const) {
    // Con una de las dos bandejas encendida, o con las dos.
    for (const canales of [undefined, []]) {
      const { s, pedir } = await preparar({ token: RECIENTE, canales, numeros: [numero] });
      assert.equal((await pedir()).status, 200);
      assert.deepEqual(s.aMeta, [], "con el token de VICINO no se pide nada");
      assert.deepEqual(s.deLaTienda, sePide ? [["se prepara", WABA, "whatsapp", ANA, 0], ["se pide", WABA, 1]] : [], JSON.stringify(numero));
    }
  }
});

test("si la base todavía no tiene esas tablas no hay nada que quitar, y no se registra ningún fallo", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE, canales: Object.assign(new Error("no existe"), { code: "PGRST205" }), numeros: [] });
  assert.equal((await pedir()).status, 200);
  assert.deepEqual([s.baja.length, s.aMeta, s.sentry.captureException.llamadas], [1, [], []]);
});

test("si la cuenta quedó a medio borrar, Meta también deja de avisar: sus datos ya no están", async () => {
  const { s, pedir } = await preparar({
    token: RECIENTE, canales: [{ pagina_id: PAGINA }],
    funcion: { status: 500, cuerpo: { error: "Datos eliminados, falta la cuenta", code: "auth_delete_failed" } },
  });
  await pedir();
  assert.deepEqual(s.aMeta, [`${PAGINA} tras 1 baja`]);
});

test("si la cuenta no se borró, sus páginas se quedan como estaban", async () => {
  for (const funcion of [
    { status: 500, cuerpo: { error: "no se pudo" } },
    { status: 409, cuerpo: { code: "cuenta_con_ordenes" } },
    { status: 403, cuerpo: { code: "identidad_requerida" } },
  ]) {
    const { s, pedir } = await preparar({ token: RECIENTE, canales: [{ pagina_id: PAGINA }], funcion });
    await pedir();
    assert.deepEqual(s.aMeta, [], String(funcion.status));
  }
  const sinConfirmar = await preparar({ canales: [{ pagina_id: PAGINA }] });
  assert.equal((await sinConfirmar.pedir()).status, 403);
  assert.deepEqual(sinConfirmar.s.aMeta, []);
});

test("si Meta no quita los avisos o no se sabe qué páginas eran, la cuenta se borra igual y queda registrado", async () => {
  const rechaza = await preparar({ token: RECIENTE, canales: [{ pagina_id: PAGINA }, { pagina_id: OTRA_PAGINA }], metaRechaza: true });
  assert.equal((await rechaza.pedir()).status, 200);
  assert.deepEqual(rechaza.s.aMeta, [`${PAGINA} tras 1 baja`, `${OTRA_PAGINA} tras 1 baja`], "que falle una no deja sin pedir la otra");
  assert.equal(rechaza.s.sentry.captureMessage.llamadas.length, 2);
  assert.equal(rechaza.s.sentry.flush.llamadas.length, 2, "esto corre ya contestada la baja: Sentry no lo manda solo");
  const [mensaje, contexto] = rechaza.s.sentry.captureMessage.llamadas[0] as [string, { tags: object; extra: object }];
  assert.match(mensaje, /no quito los avisos/);
  assert.deepEqual([contexto.tags, contexto.extra], [{ action: "account/delete", codigo: "190" }, { paginaId: PAGINA, detalle: "sintetico" }]);

  for (const falla of [{ canales: new Error("sin red") }, { numeros: new Error("sin red") }]) {
    const sinLeer = await preparar({ token: RECIENTE, ...falla });
    assert.equal((await sinLeer.pedir()).status, 200);
    assert.equal(sinLeer.s.baja.length, 1);
    assert.equal(sinLeer.s.sentry.captureException.llamadas.length, 1);
  }
});

test("si no se supo si la cuenta se borró, queda anotado de qué páginas era", async () => {
  // Los datos pudieron borrarse, y con ellos la lista: al reintentar ya no se sabria.
  for (const [nombre, falla] of [
    ["la función no contesta", { sinRespuesta: true }],
    ["contesta un error sin código", { funcion: { status: 500, cuerpo: { error: "algo falló" } } }],
  ] as const) {
    const { s, pedir } = await preparar({ token: RECIENTE, canales: [{ pagina_id: PAGINA }], ...falla });
    assert.equal((await pedir()).status, 500, nombre);
    assert.deepEqual(s.aMeta, [], `${nombre}: puede que la cuenta siga viva`);
    const [, contexto] = s.sentry.captureException.llamadas[0] as [unknown, { extra?: { paginasDeMeta?: string[] } }];
    assert.deepEqual(contexto.extra?.paginasDeMeta, [PAGINA], nombre);
  }
});

test("con la bandeja de redes apagada, borrar la cuenta no la consulta", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE });
  assert.equal((await pedir()).status, 200);
  assert.deepEqual([s.lecturasDeCanales, s.aMeta], [[], []]);
});

test("una pestaña abierta de antes, que no manda la cuenta, sigue pudiendo borrar", async () => {
  const { s, pedir } = await preparar({ token: RECIENTE });
  assert.equal((await pedir({ userId: undefined })).status, 200);
  assert.equal(s.baja.length, 1);
});
