/**
 * La ventana de Meta y el canje de lo que devuelve, con un Meta de mentira
 * (lib/pruebas/meta-falso.ts) y la base fingida. El viaje entero, con la base de verdad,
 * está en scripts/test-viaje-de-redes.ts.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { inspect } from "node:util";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import {
  TAREAS, USUARIO_DE_SISTEMA, deCuentaPersonal, errorDeMeta, metaFalso, relojDeMentira, type EnSuLugar, type OpcionesDeMeta,
} from "../pruebas/meta-falso";

type MetaLogin = typeof import("./meta-login");
type Cofre = typeof import("./cofre");
type Argumentos = Record<string, unknown>;

const VICINO = "https://vicinomarket.com";
const REGRESO = "https://conectar.vicinomarket.com/api/redes/vuelta";
const APP = "100000000000001";
const CONFIGURACION = "200000000000002";
const CONFIGURACION_DE_INSTAGRAM = "400000000000004";
const CONFIGURACION_DE_WHATSAPP = "900000000000009";
const PORTAFOLIO = "300000000000003";
/** De mentira y hechos al correr la prueba. */
const SECRETO = randomBytes(16).toString("hex");
const ENTORNO = {
  META_APP_ID: APP,
  META_LOGIN_CONFIG_MESSENGER: CONFIGURACION,
  META_LOGIN_CONFIG_INSTAGRAM: CONFIGURACION_DE_INSTAGRAM,
  META_LOGIN_CONFIG_WHATSAPP: CONFIGURACION_DE_WHATSAPP,
  META_APP_SECRET: SECRETO,
  WHATSAPP_APP_SECRET: SECRETO,
  META_GRAPH_VERSION: "v27.0",
  REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64"),
  REDES_LLAVE_MAESTRA_ACTIVA: "1",
};
const VUELTA = { intento: randomUUID(), tienda: randomUUID(), red: "messenger" } as const;
const DE_INSTAGRAM = { ...VUELTA, red: "instagram" } as const;
const DE_WHATSAPP = { ...VUELTA, red: "whatsapp" } as const;
const ESTADO = randomBytes(32).toString("hex");
const PANADERIA = { id: "500000000000005", name: "Panadería Ana", tasks: TAREAS };
const CAFE = { id: "600000000000006", name: "Café Ana", tasks: TAREAS };
const SU_INSTAGRAM = { id: "17841400000000001", username: "panaderia.ana" };
const EN_LOS_DOS = { is_on_biz_app: true, platform_type: "CLOUD_API" };
const SU_NUMERO = { id: "106540350000001", display_phone_number: "+52 222 555 0101", ...EN_LOS_DOS };
const SU_WHATSAPP = { id: "102290120000001", numeros: [SU_NUMERO] };

type DeLaBase = { error: { code: string; message: string } | null };

/** Qué bandejas están encendidas. */
interface Bandejas { meta?: boolean; whatsapp?: boolean }

async function cargar(base: DeLaBase = { error: null }, alAnotar: DeLaBase | Error = { error: null }, { meta = true, whatsapp = true }: Bandejas = {}) {
  const sentry = sentryEspia();
  const guardadas: Argumentos[] = [];
  /** De quién dijo Meta que es cada llave, si ya estaba guardada. */
  const anotadas: Argumentos[] = [];
  const createAdminClient = () => ({
    rpc: async (funcion: string, argumentos: Argumentos) => {
      if (funcion === "anotar_usuario_de_llave") {
        // La base tarda: si no se espera, se termina de conectar sin que esté anotada.
        await new Promise((seguir) => setImmediate(seguir));
        if (alAnotar instanceof Error) throw alAnotar;
        const yaEsta = guardadas.some(({ p_llave_id }) => p_llave_id === argumentos.p_llave_id);
        if (yaEsta) anotadas.push(argumentos);
        return { data: yaEsta, ...alAnotar };
      }
      assert.equal(funcion, "guardar_llave_de_red");
      guardadas.push(argumentos);
      return { data: null, ...base };
    },
  });
  const modulo = await cargarReal<MetaLogin>("lib/redes/meta-login.ts", {
    stubs: {
      "@sentry/nextjs": sentry, "@/lib/supabase/admin": { createAdminClient },
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: meta }, "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: whatsapp },
    },
  });
  return { ...modulo, sentry, guardadas, anotadas, avisos: () => sentry.captureException.llamadas.map(([, que]) => que?.tags as Record<string, string>) };
}

/** Una persona aceptó en la ventana, y Meta la regresa con su código. */
async function canjear({ base, alAnotar, bandejas, env = ENTORNO, codigo, vuelta = VUELTA, ...opciones }: Partial<OpcionesDeMeta> & {
  base?: DeLaBase; alAnotar?: DeLaBase | Error; bandejas?: Bandejas; env?: Record<string, string | undefined>; codigo?: string;
  vuelta?: typeof VUELTA | typeof DE_INSTAGRAM | typeof DE_WHATSAPP;
} = {}) {
  const suyas = {
    messenger: { regreso: REGRESO, paginas: [PANADERIA] },
    instagram: { regreso: REGRESO, instagram: [SU_INSTAGRAM] },
    whatsapp: { regreso: null, whatsapp: [SU_WHATSAPP] },
  }[vuelta.red];
  const meta = metaFalso({ app: APP, secreto: SECRETO, ...suyas, ...opciones });
  const modulo = await cargar(base, alAnotar, bandejas);
  const pedir = () => modulo.canjearEnMeta(vuelta, codigo ?? meta.nuevoCodigo(), { vicino: VICINO, env, fetch: meta.fetch });
  return { ...modulo, meta, pedir };
}

/** Contesta eso en lugar de lo de siempre cuando se pide esa ruta. */
const en = (ruta: string, contesta: () => Response | Error): EnSuLugar => ({ url }) =>
  url.pathname.replace(/^\/v\d+\.\d+\/?/, "") === ruta ? contesta() : undefined;

test("la ventana lleva la app, la configuración de Messenger, el estado y a dónde regresar", async () => {
  const { direccionEnMeta, sentry } = await cargar();
  const ventana = new URL(direccionEnMeta("messenger", ESTADO, VICINO, ENTORNO)!);
  assert.equal(ventana.origin + ventana.pathname, "https://www.facebook.com/v27.0/dialog/oauth");
  assert.deepEqual(Object.fromEntries(ventana.searchParams), {
    client_id: APP, config_id: CONFIGURACION, redirect_uri: REGRESO, state: ESTADO, response_type: "code",
  });
  assert.ok(!ventana.href.includes(SECRETO));
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("la de Instagram lleva su configuración, y siempre deja entrar con Instagram o con Facebook", async () => {
  const { direccionEnMeta, sentry } = await cargar();
  const ventana = new URL(direccionEnMeta("instagram", ESTADO, VICINO, ENTORNO)!);
  assert.equal(ventana.origin + ventana.pathname, "https://www.facebook.com/v27.0/dialog/oauth");
  assert.deepEqual(Object.fromEntries(ventana.searchParams), {
    client_id: APP, config_id: CONFIGURACION_DE_INSTAGRAM, redirect_uri: REGRESO, state: ESTADO, response_type: "code", prompt: "login",
  });
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("cada red necesita su propia configuración: sin la suya no hay ventana, y la otra sigue", async () => {
  for (const [variable, sinVentana, laOtra] of [
    ["META_LOGIN_CONFIG_INSTAGRAM", "instagram", "messenger"], ["META_LOGIN_CONFIG_MESSENGER", "messenger", "instagram"],
  ] as const) {
    const { direccionEnMeta, avisos } = await cargar();
    const env = { ...ENTORNO, [variable]: undefined };
    assert.equal(direccionEnMeta(sinVentana, ESTADO, VICINO, env), null, variable);
    assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }]);
    assert.ok(direccionEnMeta(laOtra, ESTADO, VICINO, env), variable);
  }
});

test("la de WhatsApp no es una dirección: la abre el script con la app, la versión, su configuración y el estado", async () => {
  const { direccionEnMeta, ventanaDeWhatsApp, sentry } = await cargar();
  assert.deepEqual(ventanaDeWhatsApp(ESTADO, VICINO, ENTORNO), { app: APP, version: "v27.0", configuracion: CONFIGURACION_DE_WHATSAPP, estado: ESTADO });
  assert.equal(direccionEnMeta("whatsapp", ESTADO, VICINO, ENTORNO), null);
  assert.equal(sentry.captureException.llamadas.length, 0, "no es un descuido de nadie");
});

test("sin lo suyo WhatsApp no tiene ventana, y las otras dos siguen", async () => {
  // Con el secreto de las otras no se podría contestar ni comprobar un aviso.
  for (const falta of [
    { META_APP_ID: undefined }, { META_LOGIN_CONFIG_WHATSAPP: undefined }, { META_LOGIN_CONFIG_WHATSAPP: "la-mia" }, { WHATSAPP_APP_SECRET: undefined },
    { REDES_LLAVE_MAESTRA_1: undefined },
  ]) {
    const { ventanaDeWhatsApp, avisos } = await cargar();
    assert.equal(ventanaDeWhatsApp(ESTADO, VICINO, { ...ENTORNO, ...falta }), null, inspect(falta));
    assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }]);
  }
  const { direccionEnMeta, ventanaDeWhatsApp } = await cargar();
  const sinWhatsApp = { ...ENTORNO, META_LOGIN_CONFIG_WHATSAPP: undefined, WHATSAPP_APP_SECRET: undefined };
  for (const red of ["instagram", "messenger"] as const) assert.ok(direccionEnMeta(red, ESTADO, VICINO, sinWhatsApp), red);
  assert.ok(ventanaDeWhatsApp(ESTADO, VICINO, { ...ENTORNO, META_LOGIN_CONFIG_MESSENGER: undefined, META_LOGIN_CONFIG_INSTAGRAM: undefined }));
});

test("con su bandeja apagada WhatsApp no se conecta, porque lo que llegara no se vería; las otras dos siguen", async () => {
  const { direccionEnMeta, ventanaDeWhatsApp, avisos } = await cargar(undefined, undefined, { whatsapp: false });
  assert.equal(ventanaDeWhatsApp(ESTADO, VICINO, ENTORNO), null);
  assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }], "el equipo se entera de que falta algo");
  for (const red of ["instagram", "messenger"] as const) assert.ok(direccionEnMeta(red, ESTADO, VICINO, ENTORNO), red);

  const { pedir, meta, guardadas } = await canjear({ vuelta: DE_WHATSAPP, bandejas: { whatsapp: false } });
  assert.deepEqual(await pedir(), { motivo: "meta_no_responde" });
  assert.deepEqual([meta.peticiones.length, guardadas.length], [0, 0]);
});

test("con la suya apagada tampoco Instagram ni Messenger, ni a quien ya iba a medio viaje; WhatsApp sigue", async () => {
  const SIN_LA_SUYA = { meta: false };
  for (const vuelta of [VUELTA, DE_INSTAGRAM]) {
    const { direccionEnMeta, ventanaDeWhatsApp, avisos } = await cargar(undefined, undefined, SIN_LA_SUYA);
    assert.equal(direccionEnMeta(vuelta.red, ESTADO, VICINO, ENTORNO), null, vuelta.red);
    assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }], vuelta.red);
    assert.ok(ventanaDeWhatsApp(ESTADO, VICINO, ENTORNO));

    const { pedir, meta, guardadas } = await canjear({ vuelta, bandejas: SIN_LA_SUYA });
    assert.deepEqual(await pedir(), { motivo: "meta_no_responde" }, vuelta.red);
    assert.deepEqual([meta.peticiones.length, guardadas.length], [0, 0], vuelta.red);
  }
});

test("sin algo que hace falta para terminar no hay ventana, y el equipo se entera", async () => {
  const sinElDeWhatsApp = { ...ENTORNO, WHATSAPP_APP_SECRET: undefined };
  const mal: Array<Partial<Record<keyof typeof ENTORNO, string | undefined>>> = [
    { META_APP_ID: undefined }, { META_APP_ID: "la-app" },
    { META_LOGIN_CONFIG_MESSENGER: undefined }, { META_LOGIN_CONFIG_MESSENGER: " " },
    { META_APP_SECRET: undefined }, { META_APP_SECRET: "corto" },
    { REDES_LLAVE_MAESTRA_ACTIVA: undefined }, { REDES_LLAVE_MAESTRA_ACTIVA: "2" },
    { REDES_LLAVE_MAESTRA_1: undefined }, { REDES_LLAVE_MAESTRA_1: "no-es-una-clave" },
  ];
  for (const falta of mal) {
    const { direccionEnMeta, avisos, sentry } = await cargar();
    assert.equal(direccionEnMeta("messenger", ESTADO, VICINO, { ...sinElDeWhatsApp, ...falta }), null, inspect(falta));
    assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }]);
    assert.ok(!inspect(sentry.captureException.llamadas, { depth: 9 }).includes("no-es-una-clave"));
  }
  // El App Secret puede ser el de WhatsApp: es la misma app.
  const { direccionEnMeta } = await cargar();
  assert.ok(direccionEnMeta("messenger", ESTADO, VICINO, { ...ENTORNO, META_APP_SECRET: undefined }));
});

test("sin configurar tampoco se canjea un código: no se le pregunta nada a Meta", async () => {
  const { pedir, meta, guardadas } = await canjear({ env: { ...ENTORNO, REDES_LLAVE_MAESTRA_1: undefined } });
  assert.deepEqual(await pedir(), { motivo: "meta_no_responde" });
  assert.deepEqual([meta.peticiones.length, guardadas.length], [0, 0]);
});

test("cambia el código, comprueba los permisos, lee las páginas y guarda la llave cifrada", async () => {
  const { pedir, meta, guardadas, sentry } = await canjear({ paginas: [PANADERIA, CAFE], portafolio: PORTAFOLIO });
  const canje = await pedir();
  assert.ok("comprobante" in canje);
  assert.deepEqual(canje.cuentas, ["Panadería Ana", "Café Ana"]);
  assert.deepEqual(meta.pedidas(), ["GET /oauth/access_token", "POST /", "GET /me/assigned_pages", "GET /me"]);

  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const [guardada] = guardadas;
  assert.equal(guardadas.length, 1);
  const { p_llave_id: fila, p_llave_cifrada: cifrada, ...resto } = guardada!;
  assert.deepEqual(resto, {
    p_intento_id: VUELTA.intento,
    p_permisos: ["pages_messaging", "pages_manage_metadata", "pages_show_list", "pages_read_engagement", "business_management"],
    p_opciones: [
      { cuenta_id: PANADERIA.id, nombre: "Panadería Ana", pagina_id: PANADERIA.id },
      { cuenta_id: CAFE.id, nombre: "Café Ana", pagina_id: CAFE.id },
    ],
    p_comprobante_hash: cofre.huellaDePase(canje.comprobante),
    p_negocio_meta_id: PORTAFOLIO,
    p_configuracion_id: CONFIGURACION,
    p_vence_at: undefined,
  });
  // Solo abre en su fila, su tienda y su red.
  const lugar = { fila: String(fila), tienda: VUELTA.tienda, red: VUELTA.red };
  assert.equal(cofre.abrirLlave(String(cifrada), lugar, ENTORNO).revelar(), meta.llave);
  assert.throws(() => cofre.abrirLlave(String(cifrada), { ...lugar, tienda: randomUUID() }, ENTORNO));
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("en Instagram se guardan las cuentas con su usuario, y sin página de Facebook", async () => {
  const sinUsuario = { id: "17841400000000002" };
  const { pedir, meta, guardadas, sentry } = await canjear({ vuelta: DE_INSTAGRAM, instagram: [SU_INSTAGRAM, sinUsuario], portafolio: PORTAFOLIO });
  const canje = await pedir();
  assert.ok("comprobante" in canje);
  assert.deepEqual(canje.cuentas, ["@panaderia.ana", ""], "la que no tiene nombre no sale con uno inventado");
  assert.deepEqual(meta.pedidas(), ["GET /oauth/access_token", "POST /", "GET /me/assigned_instagram_accounts", "GET /me"]);
  // El regreso va también al canjear, igual que en la ventana.
  assert.equal(meta.peticiones[0]!.url.searchParams.get("redirect_uri"), REGRESO);

  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const { p_llave_id: fila, p_llave_cifrada: cifrada, ...resto } = guardadas[0]!;
  assert.deepEqual(resto, {
    p_intento_id: DE_INSTAGRAM.intento,
    p_permisos: ["instagram_basic", "instagram_manage_messages"],
    p_opciones: [{ cuenta_id: SU_INSTAGRAM.id, nombre: "@panaderia.ana" }, { cuenta_id: sinUsuario.id, nombre: null }],
    p_comprobante_hash: cofre.huellaDePase(canje.comprobante),
    p_negocio_meta_id: PORTAFOLIO,
    p_configuracion_id: CONFIGURACION_DE_INSTAGRAM,
    p_vence_at: undefined,
  });
  const lugar = { fila: String(fila), tienda: VUELTA.tienda, red: "instagram" } as const;
  assert.equal(cofre.abrirLlave(String(cifrada), lugar, ENTORNO).revelar(), meta.llave);
  assert.throws(() => cofre.abrirLlave(String(cifrada), { ...lugar, red: "messenger" }, ENTORNO));
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("el App Secret solo va en la dirección del canje, y la llave en ninguna", async () => {
  const { pedir, meta } = await canjear({ paginas: Array.from({ length: 30 }, (_, i) => ({ id: String(700000000000000 + i), name: `Página ${i}`, tasks: TAREAS })), portafolio: PORTAFOLIO });
  await pedir();
  const [canje, lote, ...conLaLlave] = meta.peticiones;
  assert.deepEqual(Object.fromEntries([...canje!.url.searchParams].filter(([clave]) => clave !== "code")), { client_id: APP, client_secret: SECRETO, redirect_uri: REGRESO });
  // Preguntar por los permisos pide la llave en la dirección: por eso esa petición viaja dentro del cuerpo de otra.
  assert.equal(lote!.url.href, "https://graph.facebook.com/v27.0");
  assert.ok(lote!.cuerpo!.includes(meta.llave) && lote!.bearer === null);
  assert.equal(conLaLlave.length, 3, "dos de páginas y el portafolio");
  for (const { url, bearer } of conLaLlave) assert.ok(bearer === meta.llave && url.searchParams.has("appsecret_proof"));
  for (const { url } of meta.peticiones.slice(1)) assert.ok(!url.href.includes(SECRETO), url.pathname);
  for (const { url, sinGuardar, conLimite } of meta.peticiones) {
    assert.ok(!decodeURIComponent(url.href).includes(meta.llave), url.pathname);
    assert.ok(sinGuardar && conLimite, url.pathname);
  }
});

test("cuándo vence: lo que diga Meta de la llave; si no caduca, no se guarda ninguna fecha", async () => {
  const vence = Math.floor(Date.now() / 1000) + 60 * 24 * 60 * 60;
  const conFecha = await canjear({ vence });
  await conFecha.pedir();
  assert.equal(conFecha.guardadas[0]!.p_vence_at, new Date(vence * 1000).toISOString());

  // Si solo lo dice al canjear, vale lo del canje.
  const alCanjear = await canjear();
  const respuesta = () => Response.json({ access_token: alCanjear.meta.llave, token_type: "bearer", expires_in: 3600 });
  const otra = await cargar();
  await otra.canjearEnMeta(VUELTA, "x", { vicino: VICINO, env: ENTORNO, fetch: async (url, opciones) => String(url).includes("/oauth/access_token") ? respuesta() : alCanjear.meta.fetch(url, opciones) });
  const falta = Date.parse(String(otra.guardadas[0]!.p_vence_at)) - Date.now();
  assert.ok(falta > 3_500_000 && falta <= 3_600_000, String(falta));
});

test("un código vencido, ya usado o que Meta no reconoce termina en «se venció»", async () => {
  for (const vuelta of [VUELTA, DE_WHATSAPP]) {
    for (const subcodigo of [36007, 36009, undefined]) {
      const { pedir, guardadas, avisos } = await canjear({ vuelta, enSuLugar: en("oauth/access_token", () => errorDeMeta(100, { subcodigo })) });
      assert.deepEqual(await pedir(), { motivo: "codigo_vencido" });
      assert.equal(guardadas.length, 0);
      assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "canjear", codigo: subcodigo ? `100/${subcodigo}` : "100" }]);
    }
    // El mismo código dos veces: la segunda ya no vale.
    const { pedir, canjearEnMeta, meta } = await canjear({ vuelta, codigo: "" });
    await pedir();
    const codigo = meta.nuevoCodigo();
    const conEse = () => canjearEnMeta(vuelta, codigo, { vicino: VICINO, env: ENTORNO, fetch: meta.fetch });
    assert.ok("comprobante" in await conEse());
    assert.deepEqual(await conEse(), { motivo: "codigo_vencido" });
  }
});

test("lo que no se entiende termina en «Meta no contestó», en cualquiera de los pasos", async () => {
  const raras: Array<[string, () => Response | Error]> = [
    ["sin respuesta", () => new TypeError("fetch failed")],
    ["se agotó el tiempo", () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })],
    ["500", () => errorDeMeta(2, { status: 500 })],
    ["503 sin JSON", () => new Response("<html>", { status: 503 })],
    ["200 sin JSON", () => new Response("<html>")],
    ["200 vacío", () => Response.json({})],
    ["200 null", () => Response.json(null)],
    ["otra forma", () => Response.json({ access_token: 5, data: "no", 0: "x" })],
  ];
  for (const [paso, ruta, vuelta] of [
    ["canjear", "oauth/access_token", VUELTA], ["permisos", "", VUELTA], ["cuentas", "me/assigned_pages", VUELTA],
    ["cuentas", "me/assigned_instagram_accounts", DE_INSTAGRAM],
    ["cuentas", `${SU_WHATSAPP.id}/phone_numbers`, DE_WHATSAPP], ["cuentas", SU_NUMERO.id, DE_WHATSAPP],
  ] as const) {
    for (const [como, contesta] of raras) {
      const { pedir, guardadas, avisos } = await canjear({ vuelta, enSuLugar: en(ruta, contesta) });
      assert.deepEqual(await pedir(), { motivo: "meta_no_responde" }, `${paso}: ${como}`);
      assert.equal(guardadas.length, 0, `${paso}: ${como}`);
      assert.deepEqual(avisos().map((aviso) => aviso.paso), [paso], `${paso}: ${como}`);
    }
  }
  // La dirección de regreso no es la de la ventana, o el App Secret no es: es cosa nuestra, y no que el código venciera.
  for (const [codigo, subcodigo] of [[100, 36008], [1, undefined], [101, undefined]] as const) {
    const { pedir } = await canjear({ enSuLugar: en("oauth/access_token", () => errorDeMeta(codigo, { subcodigo })) });
    assert.deepEqual(await pedir(), { motivo: "meta_no_responde" });
  }
});

test("si le falta un permiso para leer o contestar no se guarda nada", async () => {
  const todos = ["pages_messaging", "pages_manage_metadata", "pages_show_list", "pages_read_engagement"];
  for (const falta of todos) {
    const { pedir, guardadas, meta } = await canjear({ permisos: todos.filter((permiso) => permiso !== falta) });
    assert.deepEqual(await pedir(), { motivo: "falta_permiso" }, falta);
    assert.equal(guardadas.length, 0);
    assert.deepEqual(meta.pedidas(), ["GET /oauth/access_token", "POST /"], "tampoco se le pregunta por sus páginas");
  }
  // El de administrar el portafolio se pide, pero sin él también se lee y se contesta.
  const { pedir } = await canjear({ permisos: todos });
  assert.ok("comprobante" in await pedir());
});

test("Instagram pide sus dos permisos, y los de las páginas ni hacen falta ni bastan", async () => {
  const [ver, mensajes] = ["instagram_basic", "instagram_manage_messages"];
  for (const permisos of [[ver], [mensajes], [], ["pages_messaging", "pages_manage_metadata", "pages_show_list", "pages_read_engagement"]] as string[][]) {
    const { pedir, guardadas, meta } = await canjear({ vuelta: DE_INSTAGRAM, permisos });
    assert.deepEqual(await pedir(), { motivo: "falta_permiso" }, permisos.join());
    assert.deepEqual([guardadas.length, meta.pedidas()], [0, ["GET /oauth/access_token", "POST /"]]);
  }
});

test("WhatsApp pide sus dos permisos", async () => {
  for (const permisos of [["whatsapp_business_management"], ["whatsapp_business_messaging"], []]) {
    const { pedir, guardadas, meta } = await canjear({ vuelta: DE_WHATSAPP, permisos });
    assert.deepEqual(await pedir(), { motivo: "falta_permiso" }, permisos.join());
    assert.deepEqual([guardadas.length, meta.pedidas()], [0, ["GET /oauth/access_token", "POST /"]]);
  }
});

test("una llave que no vale, o que es de otra app, no se guarda", async () => {
  const dice = (data: object) => () => Response.json([{ code: 200, body: JSON.stringify({ data }) }]);
  const scopes = ["pages_messaging", "pages_manage_metadata", "pages_show_list", "pages_read_engagement"];
  for (const contesta of [
    dice({ app_id: APP, is_valid: false, scopes }),
    dice({ app_id: "999999999999999", is_valid: true, scopes }),
    dice({ is_valid: true, scopes }),
    () => Response.json([null]),
    () => Response.json([{ code: 400, body: JSON.stringify({ error: { code: 190 } }) }]),
    () => Response.json([{ code: 200, body: "{" }]),
  ]) {
    const { pedir, guardadas, avisos } = await canjear({ enSuLugar: en("", contesta) });
    assert.deepEqual(await pedir(), { motivo: "meta_no_responde" });
    assert.deepEqual([guardadas.length, avisos().length], [0, 1]);
  }
});

test("solo cuentan las páginas donde se puede leer y contestar", async () => {
  const con = (id: number, tasks?: string[]) => ({ id: String(500000000000000 + id), name: `Página ${id}`, ...(tasks ? { tasks } : {}) });
  const { pedir, guardadas } = await canjear({
    paginas: [
      con(1, ["MESSAGING", "MODERATE"]),
      con(2, ["ANALYZE", "ADVERTISE"]),
      con(3, ["MESSAGING"]),
      con(4, ["PROFILE_PLUS_MESSAGING", "PROFILE_PLUS_MODERATE"]),
      con(5, ["PROFILE_PLUS_FULL_CONTROL"]),
      con(6),
      { id: "no-es-un-id", name: "Rara", tasks: TAREAS },
      { id: "500000000000007", tasks: TAREAS },
    ],
  });
  const canje = await pedir();
  assert.ok("comprobante" in canje);
  assert.deepEqual(
    (guardadas[0]!.p_opciones as Array<{ cuenta_id: string; nombre: string | null }>).map(({ cuenta_id, nombre }) => [cuenta_id.slice(-1), nombre]),
    [["1", "Página 1"], ["4", "Página 4"], ["5", "Página 5"], ["7", null]],
  );
  // La que no tiene nombre no sale con uno inventado.
  assert.deepEqual(canje.cuentas, ["Página 1", "Página 4", "Página 5", ""]);
});

test("sin ninguna página que administre: no hay nada que conectar", async () => {
  const ninguna = await canjear({ paginas: [] });
  assert.deepEqual(await ninguna.pedir(), { motivo: "sin_cuentas" });
  assert.deepEqual([ninguna.guardadas.length, ninguna.avisos().length], [0, 0]);
  // Si hay y en ninguna puede, el equipo se entera: quizá Meta les cambió el nombre a las tareas.
  const sinPoder = await canjear({ paginas: [{ ...PANADERIA, tasks: ["ANALYZE"] }] });
  assert.deepEqual(await sinPoder.pedir(), { motivo: "sin_cuentas" });
  assert.equal(sinPoder.guardadas.length, 0);
  assert.deepEqual(sinPoder.avisos(), [{ action: "viaje-de-redes", paso: "cuentas", codigo: "ninguna_deja_contestar" }]);
  // Si Meta no dijo qué se puede hacer en ninguna, no se sabe: no se dice que no administra páginas.
  const { pedir, avisos } = await canjear({ paginas: [{ id: PANADERIA.id, name: "Panadería Ana" }] });
  assert.deepEqual(await pedir(), { motivo: "meta_no_responde" });
  assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "cuentas", codigo: "sin_tareas" }]);
});

test("sigue pidiendo páginas hasta cien, y si una parte de la lista falla no se queda con la mitad", async () => {
  const muchas = Array.from({ length: 130 }, (_, i) => ({ id: String(700000000000000 + i), name: `Página ${i}`, tasks: TAREAS }));
  const { pedir, guardadas, meta } = await canjear({ paginas: muchas, porRespuesta: 40 });
  assert.ok("comprobante" in await pedir());
  const opciones = guardadas[0]!.p_opciones as Array<{ cuenta_id: string }>;
  assert.deepEqual([opciones.length, opciones[0]!.cuenta_id, opciones[99]!.cuenta_id], [100, muchas[0]!.id, muchas[99]!.id]);
  assert.equal(meta.pedidas().filter((ruta) => ruta === "GET /me/assigned_pages").length, 3);

  const aMedias = await canjear({
    paginas: muchas, porRespuesta: 40,
    enSuLugar: ({ url }) => url.searchParams.get("after") === "40" ? errorDeMeta(2, { status: 500 }) : undefined,
  });
  assert.deepEqual(await aMedias.pedir(), { motivo: "meta_no_responde" });
  assert.equal(aMedias.guardadas.length, 0);

  // Una lista que siempre dice que hay más no se queda dando vueltas.
  const sinFin = await canjear({ enSuLugar: en("me/assigned_pages", () => Response.json({ data: [PANADERIA], paging: { cursors: { after: "x" }, next: "https://graph.facebook.com/x" } })) });
  assert.deepEqual((await sinFin.pedir() as { cuentas: string[] }).cuentas, ["Panadería Ana"]);
  assert.equal(sinFin.meta.pedidas().filter((ruta) => ruta === "GET /me/assigned_pages").length, 10);
});

test("en WhatsApp se guarda el número, su cuenta y si sigue en el teléfono, y el código se canjea sin dirección", async () => {
  const deOtraCuenta = { id: "106540350000002", display_phone_number: "+52 222 555 0102", platform_type: "CLOUD_API" };
  const { pedir, meta, guardadas, anotadas, sentry } = await canjear({
    vuelta: DE_WHATSAPP, whatsapp: [SU_WHATSAPP, { id: "102290120000002", numeros: [deOtraCuenta] }], portafolio: PORTAFOLIO,
  });
  const canje = await pedir();
  assert.ok("comprobante" in canje);
  assert.deepEqual(canje.cuentas, ["+52 222 555 0101", "+52 222 555 0102"]);
  assert.deepEqual(meta.pedidas(), [
    "GET /oauth/access_token", "POST /",
    `GET /${SU_WHATSAPP.id}/phone_numbers`, `GET /${SU_NUMERO.id}`, "GET /102290120000002/phone_numbers", `GET /${deOtraCuenta.id}`,
    "GET /me",
  ]);
  assert.deepEqual([...meta.peticiones[0]!.url.searchParams.keys()], ["client_id", "client_secret", "code"]);

  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const { p_llave_id: fila, p_llave_cifrada: cifrada, ...resto } = guardadas[0]!;
  assert.deepEqual(resto, {
    p_intento_id: DE_WHATSAPP.intento,
    p_permisos: ["whatsapp_business_management", "whatsapp_business_messaging"],
    p_opciones: [
      { cuenta_id: SU_NUMERO.id, nombre: "+52 222 555 0101", waba_id: SU_WHATSAPP.id, convive: true },
      { cuenta_id: deOtraCuenta.id, nombre: "+52 222 555 0102", waba_id: "102290120000002", convive: false },
    ],
    p_comprobante_hash: cofre.huellaDePase(canje.comprobante),
    p_negocio_meta_id: PORTAFOLIO,
    p_configuracion_id: CONFIGURACION_DE_WHATSAPP,
    p_vence_at: undefined,
  });
  const lugar = { fila: String(fila), tienda: VUELTA.tienda, red: "whatsapp" } as const;
  assert.equal(cofre.abrirLlave(String(cifrada), lugar, ENTORNO).revelar(), meta.llave);
  assert.throws(() => cofre.abrirLlave(String(cifrada), { ...lugar, red: "messenger" }, ENTORNO));
  assert.deepEqual(anotadas, [{ p_llave_id: fila, p_usuario_meta_id: USUARIO_DE_SISTEMA }]);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("solo se ofrece un número que ya funciona en la nube", async () => {
  const con = (id: number, como: object) => ({ id: String(106540350000000 + id), display_phone_number: `+52 222 555 010${id}`, ...como });
  const { pedir, guardadas, avisos } = await canjear({
    vuelta: DE_WHATSAPP,
    whatsapp: [{ id: SU_WHATSAPP.id, numeros: [
      con(1, { is_on_biz_app: true, platform_type: "OTRA_COSA" }),
      con(2, EN_LOS_DOS),
      con(3, { is_on_biz_app: false, platform_type: "NOT_APPLICABLE" }),
      { id: "106540350000004", ...EN_LOS_DOS },
      { id: "no-es-un-id", ...EN_LOS_DOS },
    ] }],
  });
  assert.ok("comprobante" in await pedir());
  assert.deepEqual((guardadas[0]!.p_opciones as Array<{ cuenta_id: string; nombre: string | null }>).map(({ cuenta_id, nombre }) => [cuenta_id.slice(-1), nombre]), [["2", "+52 222 555 0102"], ["4", null]]);
  assert.deepEqual(avisos(), []);
});

test("si no compartió ningún número, o ninguno funciona en la nube, no hay nada que conectar", async () => {
  for (const whatsapp of [[], [{ id: SU_WHATSAPP.id }]]) {
    const { pedir, guardadas, avisos } = await canjear({ vuelta: DE_WHATSAPP, whatsapp });
    assert.deepEqual(await pedir(), { motivo: "sin_cuentas" });
    assert.deepEqual([guardadas.length, avisos()], [0, []]);
  }
  // Si hay y ninguno sirve, el equipo se entera: Meta no publica qué otros valores existen.
  const nuevo = { ...SU_NUMERO, is_on_biz_app: false, platform_type: "NOT_APPLICABLE" };
  const { pedir, guardadas, avisos } = await canjear({ vuelta: DE_WHATSAPP, whatsapp: [{ id: SU_WHATSAPP.id, numeros: [nuevo] }] });
  assert.deepEqual(await pedir(), { motivo: "sin_cuentas" });
  assert.deepEqual([guardadas.length, avisos()], [0, [{ action: "viaje-de-redes", paso: "cuentas", codigo: "ninguno_en_la_nube" }]]);
});

test("si Meta no dice a qué cuentas de WhatsApp dio permiso, no se sabe: no se dice que no tiene números", async () => {
  const dice = (granular_scopes: unknown) => () => Response.json([{ code: 200, body: JSON.stringify({ data: {
    app_id: APP, is_valid: true, scopes: ["whatsapp_business_management", "whatsapp_business_messaging"], user_id: USUARIO_DE_SISTEMA, granular_scopes,
  } }) }]);
  const deMensajes = { scope: "whatsapp_business_messaging", target_ids: [SU_WHATSAPP.id] };
  for (const alcances of [undefined, "todas", [], [{ scope: "whatsapp_business_management" }], [{ scope: "whatsapp_business_management", target_ids: "102290120000001" }], [deMensajes]]) {
    const { pedir, guardadas, avisos } = await canjear({ vuelta: DE_WHATSAPP, enSuLugar: en("", dice(alcances)) });
    assert.deepEqual(await pedir(), { motivo: "meta_no_responde" }, inspect(alcances));
    assert.deepEqual([guardadas.length, avisos()], [0, [{ action: "viaje-de-redes", paso: "cuentas", codigo: "sin_target_ids" }]], inspect(alcances));
  }
  // Un id con otra forma se pondría en la dirección tal cual.
  const { pedir, meta } = await canjear({ vuelta: DE_WHATSAPP, enSuLugar: en("", dice([{ scope: "whatsapp_business_management", target_ids: ["../me", SU_WHATSAPP.id] }])) });
  assert.ok("comprobante" in await pedir());
  assert.deepEqual(meta.pedidas().slice(2, 4), [`GET /${SU_WHATSAPP.id}/phone_numbers`, `GET /${SU_NUMERO.id}`]);
});

test("la cuenta de WhatsApp que se acaba de compartir se lee entera o no se ofrece nada; una vieja que ya no abre no estorba", async () => {
  const vieja = { id: "102290120000002", numeros: [{ ...SU_NUMERO, id: "106540350000002" }] };
  const noAbre = () => errorDeMeta(100, { subcodigo: 33 });
  const todas = [SU_WHATSAPP, vieja];
  for (const ruta of [`${SU_WHATSAPP.id}/phone_numbers`, SU_NUMERO.id]) {
    const { pedir, guardadas, avisos } = await canjear({ vuelta: DE_WHATSAPP, whatsapp: todas, enSuLugar: en(ruta, noAbre) });
    assert.deepEqual(await pedir(), { motivo: "meta_no_responde" }, ruta);
    assert.deepEqual([guardadas.length, avisos().map(({ codigo }) => codigo)], [0, ["100/33"]], ruta);
  }
  for (const ruta of [`${vieja.id}/phone_numbers`, vieja.numeros[0]!.id]) {
    const { pedir, guardadas, avisos } = await canjear({ vuelta: DE_WHATSAPP, whatsapp: todas, enSuLugar: en(ruta, noAbre) });
    assert.ok("comprobante" in await pedir(), ruta);
    assert.deepEqual((guardadas[0]!.p_opciones as Array<{ cuenta_id: string }>).map(({ cuenta_id }) => cuenta_id), [SU_NUMERO.id], ruta);
    assert.deepEqual(avisos().map(({ codigo }) => codigo), ["100/33"], "el equipo se entera");
  }
  // Sin nada que ofrecer y con una sin leer, no se sabe.
  const { pedir } = await canjear({ vuelta: DE_WHATSAPP, whatsapp: [{ id: SU_WHATSAPP.id }, vieja], enSuLugar: en(`${vieja.id}/phone_numbers`, noAbre) });
  assert.deepEqual(await pedir(), { motivo: "meta_no_responde" });
});

test("de WhatsApp se miran las cinco cuentas más nuevas y hasta veinte números", async () => {
  const cuentas = Array.from({ length: 7 }, (_, c) => ({
    id: String(102290120000001 + c),
    numeros: Array.from({ length: 5 }, (_, n) => ({ ...SU_NUMERO, id: String(106540350000000 + c * 10 + n) })),
  }));
  const { pedir, guardadas, meta } = await canjear({ vuelta: DE_WHATSAPP, whatsapp: cuentas });
  assert.ok("comprobante" in await pedir());
  const opciones = guardadas[0]!.p_opciones as Array<{ cuenta_id: string; waba_id: string }>;
  assert.deepEqual([opciones.length, opciones[0]!.waba_id, opciones[19]!.waba_id], [20, cuentas[0]!.id, cuentas[3]!.id]);
  assert.ok(meta.peticiones.length <= 3 + 5 + 20, String(meta.peticiones.length));

  const deUno = cuentas.map(({ id, numeros }) => ({ id, numeros: numeros.slice(0, 1) }));
  const pocos = await canjear({ vuelta: DE_WHATSAPP, whatsapp: deUno });
  await pocos.pedir();
  assert.deepEqual((pocos.guardadas[0]!.p_opciones as Array<{ waba_id: string }>).map(({ waba_id }) => waba_id), deUno.slice(0, 5).map(({ id }) => id));
});

test("entre todas las preguntas Meta tiene un tope: si se pasa no se guarda nada, y cabe en lo que duran las dos rutas", async (t) => {
  const duran = await Promise.all(["app/api/redes/vuelta/route.ts", "app/api/redes/whatsapp/codigo/route.ts"].map(async (ruta) => (await cargarReal<{ maxDuration?: number }>(ruta, {
    stubs: { "@sentry/nextjs": sentryEspia(), "@/lib/supabase/admin": { createAdminClient: () => assert.fail("no tocaba la base") } },
  })).maxDuration));
  const maxDuration = duran.includes(undefined) ? undefined : Math.min(...(duran as number[]));
  const veinte = Array.from({ length: 20 }, (_, i) => ({ ...PANADERIA, id: String(700000000000000 + i) }));
  for (const [vuelta, suyas, lista] of [
    [VUELTA, { paginas: veinte }, "GET /me/assigned_pages"], [DE_INSTAGRAM, { instagram: veinte }, "GET /me/assigned_instagram_accounts"],
    [DE_WHATSAPP, { whatsapp: [{ id: SU_WHATSAPP.id, numeros: veinte.map(({ id }) => ({ ...SU_NUMERO, id })) }] }, `GET /${SU_WHATSAPP.id}/phone_numbers`],
  ] as const) {
    // Cada respuesta llega a tiempo, y siempre dice que hay más.
    const reloj = relojDeMentira(t.mock);
    const lento = await canjear({ vuelta, ...suyas, porRespuesta: 1, enSuLugar: () => reloj.pasar(5_000) });
    assert.deepEqual(await lento.pedir(), { motivo: "meta_no_responde" }, lista);
    assert.equal(lento.guardadas.length, 0, "no se queda con media lista");
    assert.deepEqual([lento.meta.pedidas().at(-1), lento.avisos()], [lista, [{ action: "viaje-de-redes", paso: "cuentas", codigo: "sin_respuesta" }]]);
    // Después falta guardar la llave, o cerrar el intento.
    assert.ok(maxDuration !== undefined && reloj.ahora() + 15_000 <= maxDuration * 1000, `${reloj.ahora()} ms en una ruta de ${maxDuration} s`);
    t.mock.restoreAll();
  }
});

test("si el tiempo se acaba en el portafolio, la llave se guarda sin él: lo demás ya se sabe", async (t) => {
  const dos = [PANADERIA, { ...PANADERIA, id: "700000000000001" }];
  // Por lo que tarda él solo, o porque entre las demás ya se había gastado casi todo.
  for (const [cadaUna, elPortafolio, quedaSin] of [[1_000, 11_000, true], [9_000, 5_000, true], [1_000, 9_000, false]] as const) {
    const reloj = relojDeMentira(t.mock);
    const { pedir, guardadas, meta } = await canjear({
      paginas: dos, porRespuesta: 1, portafolio: PORTAFOLIO, enSuLugar: ({ url }) => reloj.pasar(url.pathname.endsWith("/me") ? elPortafolio : cadaUna),
    });
    assert.ok("comprobante" in await pedir());
    assert.equal(meta.pedidas().at(-1), "GET /me");
    assert.deepEqual([guardadas.length, guardadas[0]!.p_negocio_meta_id], [1, quedaSin ? undefined : PORTAFOLIO], `${cadaUna} y ${elPortafolio}`);
    t.mock.restoreAll();
  }
});

test("de Instagram también lee hasta cien, y no se queda con media lista", async () => {
  const muchas = Array.from({ length: 130 }, (_, i) => ({ id: `1784140000${String(i).padStart(7, "0")}`, username: `tienda.${i}` }));
  const { pedir, guardadas, meta } = await canjear({ vuelta: DE_INSTAGRAM, instagram: [{ id: "no-es-un-id", username: "rara" }, ...muchas], porRespuesta: 40 });
  assert.ok("comprobante" in await pedir());
  const opciones = guardadas[0]!.p_opciones as Array<{ cuenta_id: string; nombre: string }>;
  assert.deepEqual([opciones.length, opciones[0]!.nombre, opciones[99]!.nombre], [100, "@tienda.0", "@tienda.99"]);
  assert.equal(meta.pedidas().filter((ruta) => ruta === "GET /me/assigned_instagram_accounts").length, 3);

  const aMedias = await canjear({
    vuelta: DE_INSTAGRAM, instagram: muchas, porRespuesta: 40,
    enSuLugar: ({ url }) => url.searchParams.get("after") === "40" ? errorDeMeta(2, { status: 500 }) : undefined,
  });
  assert.deepEqual(await aMedias.pedir(), { motivo: "meta_no_responde" });
  assert.equal(aMedias.guardadas.length, 0);
});

test("una cuenta personal: si Meta lo dice, es eso y no un permiso; si solo no aparece, no hay cuentas", async () => {
  const personal = await canjear({ vuelta: DE_INSTAGRAM, enSuLugar: en("me/assigned_instagram_accounts", deCuentaPersonal) });
  assert.deepEqual(await personal.pedir(), { motivo: "cuenta_personal" });
  assert.equal(personal.guardadas.length, 0);
  assert.deepEqual(personal.avisos(), [], "lo arregla la persona");

  const ninguna = await canjear({ vuelta: DE_INSTAGRAM, instagram: [] });
  assert.deepEqual(await ninguna.pedir(), { motivo: "sin_cuentas" });
  assert.deepEqual([ninguna.guardadas.length, ninguna.avisos()], [0, []]);
});

test("si Meta dice que falta un permiso al leer las cuentas, es eso y no que no conteste", async () => {
  for (const [vuelta, ruta] of [[VUELTA, "me/assigned_pages"], [DE_INSTAGRAM, "me/assigned_instagram_accounts"]] as const) {
    for (const codigo of [10, 200]) {
      const { pedir, guardadas } = await canjear({ vuelta, enSuLugar: en(ruta, () => errorDeMeta(codigo, { status: 403 })) });
      assert.deepEqual(await pedir(), { motivo: "falta_permiso" }, ruta);
      assert.equal(guardadas.length, 0);
    }
  }
  // Lo de una cuenta personal solo lo dice Instagram: con esas palabras, en las otras dos sigue siendo un permiso.
  const deMessenger = await canjear({ enSuLugar: en("me/assigned_pages", deCuentaPersonal) });
  assert.deepEqual(await deMessenger.pedir(), { motivo: "falta_permiso" });
  const deWhatsApp = await canjear({ vuelta: DE_WHATSAPP, enSuLugar: en(`${SU_WHATSAPP.id}/phone_numbers`, deCuentaPersonal) });
  assert.deepEqual(await deWhatsApp.pedir(), { motivo: "falta_permiso" });
  // Una llave recién dada que Meta no reconoce no es un permiso que la persona pueda prender (el 0 dice lo mismo que el 190),
  // y con un número que no está en la lista no se sabe qué fue.
  for (const [vuelta, ruta] of [[VUELTA, "me/assigned_pages"], [DE_WHATSAPP, `${SU_WHATSAPP.id}/phone_numbers`]] as const) {
    for (const codigo of [190, 0, 999999]) {
      const { pedir } = await canjear({ vuelta, enSuLugar: en(ruta, () => errorDeMeta(codigo, { status: 401 })) });
      assert.deepEqual(await pedir(), { motivo: "meta_no_responde" }, `${ruta}: ${codigo}`);
    }
  }
});

test("el portafolio se guarda si Meta lo dice; si no, se conecta igual", async () => {
  for (const contesta of [() => errorDeMeta(2, { status: 500 }), () => Response.json({ id: "1" }), () => Response.json({ client_business_id: "no-es-un-id" }), () => new TypeError("fetch failed")]) {
    const { pedir, guardadas } = await canjear({ enSuLugar: en("me", contesta) });
    assert.ok("comprobante" in await pedir());
    assert.equal(guardadas[0]!.p_negocio_meta_id, undefined);
  }
});

test("se anota de quién es la llave que se acaba de guardar: con ese número avisa Meta", async () => {
  for (const vuelta of [VUELTA, DE_INSTAGRAM]) {
    const { pedir, guardadas, anotadas, avisos } = await canjear({ vuelta, portafolio: PORTAFOLIO });
    assert.ok("comprobante" in await pedir());
    assert.deepEqual(anotadas, [{ p_llave_id: guardadas[0]!.p_llave_id, p_usuario_meta_id: USUARIO_DE_SISTEMA }]);
    assert.deepEqual(avisos(), []);
  }
});

test("si Meta no dice de quién es, o no se puede anotar, se conecta igual y el equipo se entera", async () => {
  // Como número ya perdió cifras: sería otra persona.
  for (const usuario of [null, "", 122000000000001, "la-persona", "1234", { id: USUARIO_DE_SISTEMA }]) {
    const { pedir, guardadas, anotadas, avisos } = await canjear({ usuario });
    assert.ok("comprobante" in await pedir(), inspect(usuario));
    assert.deepEqual([guardadas.length, anotadas], [1, []], inspect(usuario));
    assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "de_quien", codigo: "sin_usuario" }], inspect(usuario));
  }
  // Que la base diga que no, o que ni conteste.
  for (const [alAnotar, codigo] of [[{ error: { code: "PGRST202", message: "Could not find the function" } }, "PGRST202"], [new TypeError("fetch failed"), "TypeError"]] as const) {
    const { pedir, avisos } = await canjear({ alAnotar });
    assert.ok("comprobante" in await pedir(), codigo);
    assert.deepEqual(avisos(), [{ action: "viaje-de-redes", paso: "de_quien", codigo }]);
  }
});

test("si no se sabe si la llave se guardó, lanza con el código de la base y sin su texto", async () => {
  const { pedir, anotadas } = await canjear({ base: { error: { code: "23514", message: "Failing row contains (…)" } } });
  await assert.rejects(pedir(), (error: Error) => {
    assert.equal(error.name, "guardar_23514");
    assert.ok(!inspect(error).includes("Failing row"));
    return true;
  });
  assert.deepEqual(anotadas, []);
});

test("la llave no sale en un aviso, en la consola, en lo que se contesta ni en una dirección", async (t) => {
  const consola: unknown[] = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, metodo, (...que: unknown[]) => { consola.push(que); });
  let llave = "";
  /** Las respuestas que la repiten, y la excepción que la lleva. */
  const conElla: Array<() => Response | Error> = [
    () => errorDeMeta(190, { mensaje: `Malformed access token ${llave}` }),
    () => errorDeMeta(100, { mensaje: `Invalid parameter ${llave}`, subcodigo: 36007 }),
    () => errorDeMeta(2, { status: 500, mensaje: llave }),
    () => new TypeError(`fetch https://graph.facebook.com/debug_token?input_token=${llave}`),
    () => Response.json({ token: llave, data: { nota: llave }, access_token: { valor: llave } }),
    () => new Response(`<html>${llave}</html>`),
  ];
  const nada: EnSuLugar = () => undefined;
  const casos = ([
    [VUELTA, "me/assigned_pages"], [DE_INSTAGRAM, "me/assigned_instagram_accounts"], [DE_WHATSAPP, SU_NUMERO.id],
  ] as const).flatMap(([vuelta, cuentas]) => [
    { vuelta, enSuLugar: nada },
    ...["oauth/access_token", "", cuentas, "me"].flatMap((ruta) => conElla.map((contesta) => ({ vuelta, enSuLugar: en(ruta, contesta) }))),
  ]);
  for (const { vuelta, enSuLugar } of casos) {
    const viaje = await canjear({ vuelta, enSuLugar, portafolio: PORTAFOLIO });
    llave = viaje.meta.llave;
    const contestado = await viaje.pedir().catch((error: unknown) => error);
    // La llave se reconoce hasta por un trozo.
    for (const [donde, que] of Object.entries({ contestado, sentry: viaje.sentry.captureException.llamadas, consola, base: [viaje.guardadas, viaje.anotadas], direcciones: viaje.meta.peticiones.map(({ url }) => decodeURIComponent(url.href)) })) {
      for (const texto of [inspect(que, { depth: 12, showHidden: true }), JSON.stringify(que) ?? ""]) {
        for (let i = 0; i + 12 <= llave.length; i += 4) assert.ok(!texto.includes(llave.slice(i, i + 12)), donde);
        if (donde !== "direcciones") assert.ok(!texto.includes(SECRETO), donde);
      }
    }
  }
  assert.deepEqual(consola, []);
});
