/**
 * El último paso de una conexión, con la llave de la tienda abierta de verdad y un Meta de
 * mentira. La base solo contesta: el viaje entero está en scripts/test-conectar-con-meta.ts.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, test } from "node:test";
import { inspect } from "node:util";
import { TOPE_ACCION_MS } from "../auth/con-tope";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { TAREAS, conMensajesApagados, deCuentaPersonal, errorDeMeta, metaFalso, type EnSuLugar, type PeticionAMeta } from "../pruebas/meta-falso";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";

type Cofre = typeof import("./cofre");
type Modulo = typeof import("./prender-avisos");
type DeLaBase = { data: unknown; error: { code: string; message: string } | null };

const APP = "100000000000001";
const PAGINA = "500000000000005";
const INSTAGRAM = "17841400000000001";
const NUMERO = "400000000000004";
const WABA = "600000000000006";
const TIENDA = randomUUID();
const CUENTAS = {
  messenger: { id: randomUUID(), cuenta_id: PAGINA, pagina_id: PAGINA },
  /** Un Instagram que conectó el vendedor no tiene página: en su lugar la base guarda el id de la cuenta. */
  instagram: { id: randomUUID(), cuenta_id: INSTAGRAM, pagina_id: INSTAGRAM },
  /** Un WhatsApp tiene los dos: el número, y la cuenta por la que llegan sus avisos. */
  whatsapp: { id: randomUUID(), cuenta_id: NUMERO, pagina_id: WABA },
};
type Red = keyof typeof CUENTAS;
/** Los que necesita la bandeja para leer, y para saber qué se contestó desde otro lado. */
const AVISOS = ["messages", "message_echoes", "message_deliveries", "message_reads", "message_edits", "messaging_postbacks"];

const ENTORNO: Record<string, string> = {
  META_APP_ID: APP,
  META_APP_SECRET: randomBytes(16).toString("hex"),
  META_GRAPH_VERSION: "v27.0",
  // Otro, para que se note si una llave de WhatsApp se prueba con el de las otras dos.
  WHATSAPP_APP_SECRET: randomBytes(16).toString("hex"),
  WHATSAPP_GRAPH_VERSION: "v27.0",
  REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64"),
  REDES_LLAVE_MAESTRA_ACTIVA: "1",
};
const antes = Object.fromEntries(Object.keys(ENTORNO).map((variable) => [variable, process.env[variable]]));
const poner = (env: Record<string, string | undefined>) => {
  for (const [variable, valor] of Object.entries(env)) {
    if (valor === undefined) delete process.env[variable];
    else process.env[variable] = valor;
  }
};
afterEach(() => poner(antes));

async function preparar({ red = "messenger", enSuLugar, leer, anotar = { data: true, error: null }, conexion = "bien", env = {} }: {
  red?: Red; enSuLugar?: EnSuLugar; leer?: DeLaBase; anotar?: DeLaBase; env?: Record<string, string | undefined>;
  /** Cómo está la cuenta en la base cuando ya se le pidió todo a Meta. Null: se borró. */
  conexion?: string | null;
} = {}) {
  poner({ ...ENTORNO, ...env });
  const cuenta = CUENTAS[red];
  const meta = metaFalso({
    app: APP, secreto: red === "whatsapp" ? ENTORNO.WHATSAPP_APP_SECRET! : ENTORNO.META_APP_SECRET!, regreso: "",
    paginas: [{ id: PAGINA, name: "Panadería Ana", tasks: TAREAS }], instagram: [{ id: INSTAGRAM, username: "panaderia.ana" }],
    whatsapp: [{ id: WABA, numeros: [{ id: NUMERO, platform_type: "CLOUD_API" }] }], enSuLugar,
  });
  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const fila = randomUUID();
  const guardada = { llave_id: fila, llave_cifrada: cofre.cifrarLlave(new cofre.Llave(meta.llave), { fila, tienda: TIENDA, red }, ENTORNO) };
  const anotadas: unknown[] = [];
  const sentry = sentryEspia();
  const [tabla, columna] = red === "whatsapp" ? ["canales_whatsapp", "waba_id"] : ["canales_meta", "pagina_id"];
  const { cliente: tablas } = crearSupabaseFalso({ usuario: null, tablas: { [tabla]: ({ searchParams }) => {
    assert.equal(searchParams.get(columna), `eq.${cuenta.pagina_id}`);
    return conexion ? [{ id: cuenta.id, conexion }] : [];
  } } });
  const createAdminClient = () => ({
    from: tablas.from.bind(tablas),
    rpc: async (funcion: string, argumentos: Record<string, unknown>) => {
      if (funcion === "leer_llave_de_red") {
        assert.deepEqual(argumentos, { p_red: red, p_canal_id: cuenta.id, p_negocio_id: TIENDA });
        return leer ?? { data: guardada, error: null };
      }
      assert.equal(funcion, "anotar_conexion_de_red");
      assert.equal(argumentos.p_llave_id, fila);
      anotadas.push(argumentos.p_conexion);
      return anotar;
    },
  });
  const { prenderAvisos } = await cargarReal<Modulo>("lib/redes/prender-avisos.ts", {
    stubs: { "@sentry/nextjs": sentry, "@/lib/supabase/admin": { createAdminClient } },
    globales: { fetch: meta.fetch },
  });
  return {
    meta, anotadas, sentry,
    prender: () => prenderAvisos(cuenta, red, TIENDA),
    avisos: () => sentry.captureException.llamadas.map(([, que]) => que?.tags),
  };
}

const PASOS = {
  llave_de_pagina: ({ metodo, url }: PeticionAMeta) => metodo === "GET" && url.searchParams.get("fields") === "access_token",
  prender: ({ metodo, url }: PeticionAMeta) => metodo === "POST" && url.pathname.endsWith("/subscribed_apps"),
  comprobar: ({ metodo, url }: PeticionAMeta) => metodo === "GET" && url.pathname.endsWith("/subscribed_apps"),
};
const PASOS_EN_ORDEN = Object.entries(PASOS);
const PASOS_DE_INSTAGRAM = {
  prender: PASOS.prender,
  comprobar: ({ url }: PeticionAMeta) => url.pathname.endsWith("/conversations"),
};
const PASOS_DE_INSTAGRAM_EN_ORDEN = Object.entries(PASOS_DE_INSTAGRAM);
const PASOS_DE_WHATSAPP = {
  numero: ({ url }: PeticionAMeta) => url.pathname.endsWith(`/${NUMERO}`),
  prender: PASOS.prender,
  comprobar: PASOS.comprobar,
};
/** Cada paso de las dos que preguntan qué avisos quedaron. */
const PASO_A_PASO = [
  ...PASOS_EN_ORDEN.map(([paso, esEste]) => ["messenger", paso, esEste] as const),
  ...Object.entries(PASOS_DE_WHATSAPP).map(([paso, esEste]) => ["whatsapp", paso, esEste] as const),
];
const deCuentaPersonalPeroCaido = () => errorDeMeta(10, { status: 500, mensaje: "(#10) Access is denied because the instagram account type is not business or creator." });
const enInstagram = (esEste: (peticion: PeticionAMeta) => boolean, contesta: () => Response | Error) =>
  preparar({ red: "instagram", enSuLugar: (peticion) => esEste(peticion) ? contesta() : undefined });

test("prende los avisos de la página, comprueba que quedaron y anota que está bien", async () => {
  const { prender, meta, anotadas, sentry } = await preparar();
  assert.equal(await prender(), "bien");
  assert.deepEqual(meta.pedidas(), [`GET /${PAGINA}`, `POST /${PAGINA}/subscribed_apps`, `GET /${PAGINA}/subscribed_apps`]);
  assert.deepEqual(meta.avisos.get(PAGINA), AVISOS);
  assert.deepEqual(anotadas, ["bien"]);
  assert.equal(sentry.captureException.llamadas.length, 0);

  // Repetirlo deja todo igual.
  assert.equal(await prender(), "bien");
  assert.deepEqual([meta.avisos.get(PAGINA), anotadas], [AVISOS, ["bien", "bien"]]);
});

test("en Instagram los prende en la cuenta con la llave de la tienda, sin pedir otra, y comprueba que deje leer sus mensajes", async () => {
  const { prender, meta, anotadas, sentry } = await preparar({ red: "instagram" });
  assert.equal(await prender(), "bien");
  assert.deepEqual(meta.pedidas(), [`POST /${INSTAGRAM}/subscribed_apps`, `GET /${INSTAGRAM}/conversations`]);
  assert.ok(meta.peticiones.every(({ bearer }) => bearer === meta.llave));
  assert.deepEqual(meta.avisos.get(INSTAGRAM), ["messages", "messaging_postbacks", "messaging_seen"]);
  assert.deepEqual([anotadas, sentry.captureException.llamadas.length], [["bien"], 0]);
});

test("en WhatsApp mira que el número siga funcionando con Meta, prende los avisos de su cuenta y comprueba que quedaron", async () => {
  const { prender, meta, anotadas, sentry } = await preparar({ red: "whatsapp" });
  assert.equal(await prender(), "bien");
  assert.deepEqual(meta.pedidas(), [`GET /${NUMERO}`, `POST /${WABA}/subscribed_apps`, `GET /${WABA}/subscribed_apps`]);
  assert.ok(meta.peticiones.every(({ bearer }) => bearer === meta.llave));
  assert.equal(meta.avisos.has(WABA), true);
  assert.deepEqual([anotadas, sentry.captureException.llamadas.length], [["bien"], 0]);
});

const conElNumero = (platform_type?: string): EnSuLugar => (peticion) =>
  PASOS_DE_WHATSAPP.numero(peticion) ? Response.json({ id: NUMERO, platform_type }) : undefined;

test("un número que ahora no está conectado con Meta se queda como estaba y con su llave, y el equipo se entera", async () => {
  // Meta no publica qué otros valores hay: con ninguno se tira la llave.
  for (const donde of ["NOT_APPLICABLE", "OTRO_QUE_NO_CONOCEMOS"]) {
    const { prender, meta, anotadas, avisos } = await preparar({ red: "whatsapp", enSuLugar: conElNumero(donde) });
    assert.equal(await prender(), "fuera_de_la_nube");
    assert.deepEqual([anotadas, meta.pedidas()], [[], [`GET /${NUMERO}`]], "ni se anota ni se le prende nada");
    assert.deepEqual(avisos(), [{ action: "prenderAvisos", red: "whatsapp", paso: "numero", codigo: "fuera_de_la_nube" }]);
  }
});

test("si Meta no dice por dónde funciona el número, no se sabe: la cuenta se queda como estaba", async () => {
  const { prender, meta, anotadas, avisos } = await preparar({ red: "whatsapp", enSuLugar: conElNumero() });
  assert.equal(await prender(), "sin_respuesta");
  assert.deepEqual([anotadas, meta.avisos.size, avisos()], [[], 0, [{ action: "prenderAvisos", red: "whatsapp", paso: "numero", codigo: "sin_codigo" }]]);
});

test("con los mensajes apagados en Instagram se anota eso y la llave se queda; al prenderlos vuelve a estar bien", async () => {
  // La documentación no dice si ya se nota al prender los avisos o hasta que se piden los mensajes.
  for (const [paso, esEste] of PASOS_DE_INSTAGRAM_EN_ORDEN) {
    const { prender, anotadas, sentry } = await enInstagram(esEste, conMensajesApagados);
    assert.equal(await prender(), "mensajes_apagados", paso);
    assert.deepEqual([anotadas, sentry.captureException.llamadas.length], [["mensajes_apagados"], 0], "lo arregla la persona, no el equipo");
  }
  const { prender, meta, anotadas } = await preparar({ red: "instagram" });
  meta.mensajesApagados.add(INSTAGRAM);
  assert.equal(await prender(), "mensajes_apagados");
  meta.mensajesApagados.clear();
  assert.equal(await prender(), "bien");
  assert.deepEqual(anotadas, ["mensajes_apagados", "bien"]);
});

test("si la cuenta de Instagram ya es personal, esa llave se tira: hay que cambiarla y volver a conectar", async () => {
  for (const [paso, esEste] of PASOS_DE_INSTAGRAM_EN_ORDEN) {
    const { prender, anotadas, sentry } = await enInstagram(esEste, deCuentaPersonal);
    assert.equal(await prender(), "cuenta_personal", paso);
    assert.deepEqual([anotadas, sentry.captureException.llamadas.length], [["reconectar"], 0]);
  }
  // Si no se pudo tirar, no se dice que ya está.
  const { prender, meta } = await preparar({ red: "instagram", anotar: { data: null, error: { code: "57P01", message: "sin base" } } });
  meta.personales.add(INSTAGRAM);
  assert.equal(await prender(), "fallo");
});

test("en Instagram, un permiso que falta y quedarse sin respuesta son lo mismo que en Messenger", async () => {
  for (const [paso, esEste] of PASOS_DE_INSTAGRAM_EN_ORDEN) {
    for (const [contesta, codigo, quedo] of [
      [() => errorDeMeta(10, { status: 403 }), "10", "falta_permiso"],
      [() => errorDeMeta(200, { status: 403 }), "200", "falta_permiso"],
      [() => new TypeError("fetch failed"), "sin_codigo", "sin_respuesta"],
      [() => new Response("<html>", { status: 503 }), "sin_codigo", "sin_respuesta"],
      [() => errorDeMeta(2, { status: 500 }), "2", "sin_respuesta"],
      [() => errorDeMeta(4), "4", "sin_respuesta"],
      // Un 5xx no dice nada de la cuenta, traiga el número que traiga.
      [() => errorDeMeta(100, { status: 500 }), "100", "sin_respuesta"],
      [() => errorDeMeta(200, { status: 503 }), "200", "sin_respuesta"],
      [() => errorDeMeta(190, { status: 500 }), "-4", "sin_respuesta"],
      [deCuentaPersonalPeroCaido, "-6", "sin_respuesta"],
      [() => errorDeMeta(80002, { status: 429 }), "80002", "sin_respuesta"],
      [() => errorDeMeta(80006), "80006", "sin_respuesta"],
      [() => errorDeMeta(341), "341", "sin_respuesta"],
    ] as const) {
      const { prender, anotadas, avisos } = await enInstagram(esEste, contesta);
      assert.equal(await prender(), quedo, `${paso}: ${codigo}`);
      assert.deepEqual(anotadas, quedo === "sin_respuesta" ? [] : [quedo]);
      assert.deepEqual(avisos(), [{ action: "prenderAvisos", red: "instagram", paso, codigo }]);
    }
  }
});

test("que Meta no vea vinculados su Instagram y su página no es un permiso: la cuenta se queda como estaba, y el equipo se entera", async () => {
  for (const [paso, esEste] of PASOS_DE_INSTAGRAM_EN_ORDEN) {
    const { prender, anotadas, avisos } = await enInstagram(esEste, () => errorDeMeta(10, { status: 403, subcodigo: 2534077 }));
    assert.equal(await prender(), "sin_vincular", paso);
    assert.deepEqual([anotadas, avisos()], [[], [{ action: "prenderAvisos", red: "instagram", paso, codigo: "2534077" }]]);
  }
});

test("un 200 que no trae la lista de mensajes no es que los deje leer", async () => {
  for (const contesta of [() => Response.json({}), () => Response.json({ data: "x" }), () => new Response("<html>"), () => new Response(null, { status: 204 })]) {
    const { prender, anotadas, avisos } = await enInstagram(PASOS_DE_INSTAGRAM.comprobar, contesta);
    assert.equal(await prender(), "sin_respuesta");
    assert.deepEqual([anotadas, avisos()], [[], [{ action: "prenderAvisos", red: "instagram", paso: "comprobar", codigo: "sin_codigo" }]]);
  }
});

test("en Messenger, que Meta hable de una cuenta personal o de mensajes apagados es un permiso, y la llave se queda", async () => {
  for (const [paso, esEste] of PASOS_EN_ORDEN) {
    for (const contesta of [deCuentaPersonal, conMensajesApagados]) {
      const { prender, anotadas } = await preparar({ enSuLugar: (peticion) => esEste(peticion) ? contesta() : undefined });
      assert.equal(await prender(), "falta_permiso", paso);
      assert.deepEqual(anotadas, ["falta_permiso"]);
    }
  }
});

test("en Instagram la llave se da por perdida si Meta la rechaza al prender los avisos", async () => {
  const { prender, meta, anotadas } = await enInstagram(PASOS_DE_INSTAGRAM.prender, () => errorDeMeta(190, { status: 401 }));
  assert.equal(await prender(), "reconectar");
  assert.deepEqual([anotadas, meta.pedidas().length], [["reconectar"], 2], "dos veces, y ya no pregunta más");
});

test("si Meta prendió los avisos y no admite la pregunta por los mensajes, vale lo primero y el equipo se entera", async () => {
  // Que diga que la llave no vale tampoco cuenta: acaba de servir para prenderlos.
  for (const [contesta, codigo] of [
    [() => errorDeMeta(100), "100"], [() => errorDeMeta(100, { subcodigo: 33 }), "33"], [() => errorDeMeta(999999), "999999"],
    [() => errorDeMeta(190), "-4"], [() => errorDeMeta(102), "102"], [() => errorDeMeta(0), "0"],
    [() => errorDeMeta(10, { status: 403, subcodigo: 2018336 }), "2018336"],
  ] as const) {
    const { prender, anotadas, avisos } = await enInstagram(PASOS_DE_INSTAGRAM.comprobar, contesta);
    assert.equal(await prender(), "bien");
    assert.deepEqual([anotadas, avisos()], [["bien"], [{ action: "prenderAvisos", red: "instagram", paso: "comprobar", codigo }]]);
  }
  // Si lo que no admite es que los prenda, no están prendidos.
  for (const [codigo, quedo, anota] of [[100, "sin_respuesta", []], [102, "falta_permiso", ["falta_permiso"]], [0, "falta_permiso", ["falta_permiso"]]] as const) {
    const sinPrender = await enInstagram(PASOS_DE_INSTAGRAM.prender, () => errorDeMeta(codigo));
    assert.equal(await sinPrender.prender(), quedo, String(codigo));
    assert.deepEqual(sinPrender.anotadas, anota);
  }
  const nada = await enInstagram(PASOS_DE_INSTAGRAM.prender, () => Response.json({ success: false }));
  assert.equal(await nada.prender(), "sin_respuesta");
});

test("si Meta no contesta en algún paso, la cuenta se queda como estaba y el equipo sabe en cuál fue", async () => {
  const mal: Array<[() => Response | Error, string]> = [
    [() => new TypeError("fetch failed"), "sin_codigo"],
    [() => new Response("<html>", { status: 503 }), "sin_codigo"],
    [() => errorDeMeta(2, { status: 500 }), "2"],
    [() => errorDeMeta(4, { status: 400 }), "4"],
    [() => errorDeMeta(200, { status: 500 }), "200"],
    // La pregunta de la página sí está documentada: si no la entiende, no se sabe si quedaron.
    [() => errorDeMeta(100), "100"],
    [() => errorDeMeta(999999), "999999"],
  ];
  for (const [red, paso, esEste] of PASO_A_PASO) {
    for (const [contesta, codigo] of mal) {
      const { prender, anotadas, avisos } = await preparar({ red, enSuLugar: (peticion) => esEste(peticion) ? contesta() : undefined });
      assert.equal(await prender(), "sin_respuesta", `${red} ${paso} ${codigo}`);
      assert.deepEqual(anotadas, []);
      assert.deepEqual(avisos(), [{ action: "prenderAvisos", red, paso, codigo }]);
    }
  }
});

test("aunque Meta tarde lo más que se le espera en cada paso, contesta antes de que la pantalla se canse", async (t) => {
  const esperas: number[] = [];
  const conLimite = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => { esperas.push(ms); return conLimite(ms); });
  for (const [red, preguntas] of [["messenger", 3], ["instagram", 2], ["whatsapp", 3]] as const) {
    esperas.length = 0;
    assert.equal(await (await preparar({ red })).prender(), "bien");
    assert.equal(esperas.length, preguntas, red);
    assert.ok(esperas.reduce((suma, ms) => suma + ms, 0) < TOPE_ACCION_MS, String(esperas));
  }
});

test("si falta un permiso se anota, sea cual sea el paso donde Meta lo diga", async () => {
  for (const [red, paso, esEste] of PASO_A_PASO) {
    // Con un 0 o un 102 también tiene que volver a conectar, pero no tiran la llave: por qué, en clasificar.ts.
    for (const codigo of [10, 200, 0, 102]) {
      const { prender, anotadas } = await preparar({ red, enSuLugar: (peticion) => esEste(peticion) ? errorDeMeta(codigo, { status: 403 }) : undefined });
      assert.equal(await prender(), "falta_permiso", `${red} ${paso}`);
      assert.deepEqual(anotadas, ["falta_permiso"]);
    }
  }
  // Meta no da la llave de una página que ya no está compartida: contesta sin ella.
  const { prender, anotadas } = await preparar({ enSuLugar: (peticion) => PASOS.llave_de_pagina(peticion) ? Response.json({ id: PAGINA }) : undefined });
  assert.equal(await prender(), "falta_permiso");
  assert.deepEqual(anotadas, ["falta_permiso"]);
});

test("una llave rechazada una vez se vuelve a probar; dos seguidas, hay que conectar otra vez", async () => {
  for (const [red, paso, esEste] of PASO_A_PASO) {
    let veces = 0;
    const una = await preparar({ red, enSuLugar: (peticion) => esEste(peticion) && (veces += 1) === 1 ? errorDeMeta(190, { status: 401 }) : undefined });
    assert.equal(await una.prender(), "bien", `${red} ${paso}`);
    assert.deepEqual(una.anotadas, ["bien"]);

    const siempre = await preparar({ red, enSuLugar: (peticion) => esEste(peticion) ? errorDeMeta(190, { status: 401 }) : undefined });
    assert.equal(await siempre.prender(), "reconectar", `${red} ${paso}`);
    assert.deepEqual(siempre.anotadas, ["reconectar"], "la base ya tiró esa llave: no se anota nada más");
  }
});

test("un «sí» de Meta no basta: tienen que estar todos, y en nuestra app", async () => {
  const lista = (data: unknown): EnSuLugar => (peticion) => PASOS.comprobar(peticion) ? Response.json({ data }) : undefined;
  const conTodos = { subscribed_fields: AVISOS };
  for (const [enSuLugar, codigo] of [
    [lista([]), "incompletos"],
    [lista([{ id: "900000000000009", ...conTodos }]), "incompletos"],
    [lista([{ id: APP, subscribed_fields: AVISOS.slice(1) }]), "incompletos"],
    [lista([{ id: APP }]), "incompletos"],
    [lista("otra forma"), "sin_codigo"],
  ] as const) {
    const { prender, anotadas, avisos } = await preparar({ enSuLugar });
    assert.equal(await prender(), "sin_respuesta");
    assert.deepEqual(anotadas, []);
    assert.deepEqual(avisos(), [{ action: "prenderAvisos", red: "messenger", paso: "comprobar", codigo }]);
  }
  // En una cuenta de WhatsApp no dice cuáles: basta con que salga nuestra app.
  const deOtra = { whatsapp_business_api_data: { id: "900000000000009", name: "Otra app" } };
  for (const [data, codigo] of [[[], "incompletos"], [[deOtra], "incompletos"], [{ id: APP }, "sin_codigo"]] as const) {
    const { prender, anotadas, avisos } = await preparar({ red: "whatsapp", enSuLugar: lista(data) });
    assert.equal(await prender(), "sin_respuesta");
    assert.deepEqual([anotadas, avisos()], [[], [{ action: "prenderAvisos", red: "whatsapp", paso: "comprobar", codigo }]]);
  }
  // Y si al prenderlos no dice que sí, tampoco.
  for (const red of ["messenger", "whatsapp"] as const) {
    const { prender } = await preparar({ red, enSuLugar: (peticion) => PASOS.prender(peticion) ? Response.json({ success: false }) : undefined });
    assert.equal(await prender(), "sin_respuesta");
  }
});

test("sin llave guardada hay que conectar otra vez; si lo que falla es nuestro, no se le echa la culpa a la conexión", async () => {
  const sinLlave = await preparar({ leer: { data: null, error: null } });
  assert.equal(await sinLlave.prender(), "reconectar");
  const nuestros = [
    { leer: { data: null, error: { code: "57P01", message: "sin base" } } },
    { env: { REDES_LLAVE_MAESTRA_1: undefined } },
    { env: { META_APP_ID: undefined } },
  ];
  for (const [i, caso] of nuestros.entries()) {
    const { prender, meta, anotadas, sentry } = await preparar(caso);
    assert.equal(await prender(), "fallo", String(i));
    assert.deepEqual([meta.peticiones.length, anotadas.length, sentry.captureException.llamadas.length], [0, 0, 1], String(i));
  }
  // La llave dejó de ser la de esa cuenta mientras se comprobaba, o no se pudo anotar.
  for (const anotar of [{ data: false, error: null }, { data: null, error: { code: "57P01", message: "sin base" } }]) {
    assert.equal(await (await preparar({ anotar })).prender(), "fallo");
  }
});

test("si mientras tanto su tienda la soltó o se dio de baja, los avisos se vuelven a apagar", async () => {
  const YA_NO = { data: false, error: null };
  for (const [red, donde] of [["messenger", PAGINA], ["instagram", INSTAGRAM], ["whatsapp", WABA]] as const) {
    const seQuita = `DELETE /${donde}/subscribed_apps`;
    for (const conexion of ["desconectada", null]) {
      const { prender, meta, sentry } = await preparar({ red, anotar: YA_NO, conexion });
      assert.equal(await prender(), "fallo");
      assert.deepEqual([meta.pedidas().at(-1), meta.avisos.size, sentry.captureException.llamadas.length], [seQuita, 0, 0]);

      // Meta los prendió y ya no contestó cómo quedaron, o lo que dice no se anota: se mira igual.
      for (const [contesta, quedo] of [
        [() => new TypeError("fetch failed"), "sin_respuesta"], [() => errorDeMeta(10, { subcodigo: 2534077 }), "sin_vincular"],
      ] as const) {
        const aMedias = await preparar({ red, conexion, enSuLugar: (peticion) =>
          PASOS.comprobar(peticion) || PASOS_DE_INSTAGRAM.comprobar(peticion) ? contesta() : undefined });
        assert.equal(await aMedias.prender(), quedo);
        assert.deepEqual([aMedias.meta.pedidas().at(-1), aMedias.meta.avisos.size, aMedias.anotadas], [seQuita, 0, []]);
      }

      if (red !== "whatsapp") continue;
      // Sin conexión con Meta no se le prende nada, pero podían seguir los de antes.
      const fuera = await preparar({ red, conexion, enSuLugar: conElNumero("NOT_APPLICABLE") });
      assert.equal(await fuera.prender(), "fuera_de_la_nube");
      assert.deepEqual([fuera.meta.pedidas(), fuera.anotadas], [[`GET /${NUMERO}`, seQuita], []]);
    }
    // La volvió a conectar, o le tiró la llave otra revisión: sigue siendo suya.
    for (const conexion of ["conectando", "reconectar"]) {
      const { prender, meta } = await preparar({ red, anotar: YA_NO, conexion });
      assert.equal(await prender(), "fallo");
      assert.deepEqual([meta.avisos.has(donde), meta.pedidas().includes(seQuita)], [true, false], conexion);
    }
  }
});

test("ni la llave de la tienda ni la de su página salen en un aviso, en la consola o en una dirección", async (t) => {
  const consola: unknown[] = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, metodo, (...que: unknown[]) => { consola.push(que); });
  for (const [red, , esEste] of [...PASO_A_PASO, ...PASOS_DE_INSTAGRAM_EN_ORDEN.map(([paso, esEste]) => ["instagram", paso, esEste] as const)]) {
    for (const contesta of [
      (llave: string) => errorDeMeta(100, { mensaje: `Malformed access token ${llave}` }),
      (llave: string) => errorDeMeta(190, { mensaje: llave }),
      (llave: string) => new TypeError(`fetch https://graph.facebook.com/x?access_token=${llave}`),
      (llave: string) => Response.json({ id: llave, data: [{ id: llave }], error: { message: llave } }),
    ]) {
      const { prender, meta, sentry } = await preparar({ red, enSuLugar: (peticion) => esEste(peticion) ? contesta(peticion.bearer!) : undefined });
      const quedo = await prender();
      const visto = inspect([quedo, sentry.captureException.llamadas, consola, meta.peticiones.map(({ url }) => decodeURIComponent(url.href))], { depth: 12, showHidden: true });
      for (const llave of meta.secretas) assert.ok(!visto.includes(llave) && !visto.includes(llave.slice(8, 24)));
    }
  }
  assert.deepEqual(consola, []);
});
