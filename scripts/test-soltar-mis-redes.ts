// PostgreSQL en WASM, sin red, cuentas ni llaves reales: el navegador y Meta son fingidos.
//
// Soltar una cuenta desde «Mis redes»: primero Meta deja de avisar y despues la base deja de guardar. Se suelta aunque Meta
// no conteste, no se apagan los avisos de una pagina ni de una cuenta de WhatsApp que alguien mas usa, y con la bandera
// apagada quien ya conecto algo lo sigue pudiendo ver, comprobar y soltar. Y al borrar la cuenta de VICINO, Meta tambien deja
// de avisar de lo que conecto su tienda. Lo que habla con Meta, las acciones, la ruta de la baja y la base son los de verdad.
//
//   pnpm exec tsx scripts/test-soltar-mis-redes.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { errorDeMeta, type EnSuLugar, type PeticionAMeta } from "../apps/web/lib/pruebas/meta-falso";
import { ADMIN, idDeMeta, llamar, nuevaTienda, pasosEn, telefono, type Fila, type Papel } from "./lib/pglite-redes";
import {
  CON_META, DE_LOS_AVISOS, LOS_DOS, TABLA, abrirBase, canalDe, cerrarBase, cofre, conectaElEquipo, db, filas, llavesDe, pausaElEquipo, preparar, seQuita,
  type Escena, type RedConMeta,
} from "./lib/tienda-con-meta";
import { CONFIGURADO, Navegador, encender, type OpcionesDelServidor } from "./lib/viaje-de-redes";

before(abrirBase);
after(cerrarBase);

const CUENTA = { messenger: "Panadería Ana", instagram: "@panaderia.ana", whatsapp: "+52 222 555 0101" };
const NOMBRE = { messenger: "Messenger", instagram: "Instagram", whatsapp: "WhatsApp" };
/** Preguntarle a la base si esa cuenta de WhatsApp la usa alguien mas. */
const SI_LA_USA_OTRA = "otra_tienda_usa_la_cuenta_de_whatsapp";
/** Ya suelta, dice hasta que dia siguen sus conversaciones: 30, sin las ultimas 4 horas. */
const siguenHasta = () => new Intl.DateTimeFormat("es-MX", { dateStyle: "long", timeZone: "America/Mexico_City" }).format(Date.now() + (30 * 24 - 4) * 3_600_000);
const nada = (red: RedConMeta) => ({ conexion: { red, estado: "no_conectado", cuenta: null, permisos: [] } });
const EL_TOKEN_DE_LA_APP = `${CONFIGURADO.META_APP_ID}|${CONFIGURADO.META_APP_SECRET}`;
const NO_EXISTE = /NEXT_HTTP_ERROR_FALLBACK;404/;
const sinBase = () => { throw Object.assign(new Error("sin base"), { code: "57P01" }); };

/** Una tienda con su cuenta conectada. Desde ahi, `pasos` dice que se le pide a Meta y a la base, en orden. */
async function conCuenta(escena: Escena = {}) {
  const pasos: string[] = [];
  const cambia: { enMeta?: EnSuLugar; enLaBase?: (que: string, papel: Papel) => unknown } = {};
  const ana = await preparar({ ...escena, servidor: { ...escena.servidor, alLlamar: (que, papel) => {
    const paso = `${que} (${papel})`;
    // Las suyas se leen de las dos tablas a la vez, y no siempre en el mismo orden: se apunta una. Tampoco cuenta mirar si la base ya las borra.
    if (!["canales_whatsapp (authenticated)", "conversaciones_meta (authenticated)"].includes(paso)) pasos.push(paso);
    return cambia.enLaBase?.(que, papel);
  } } });
  ana.enVivo.enSuLugar = (peticion) => {
    pasos.push(`Meta: ${peticion.metodo} ${peticion.url.pathname.replace(/^\/v[\d.]+/, "")}`);
    return cambia.enMeta?.(peticion) ?? undefined;
  };
  const { red, cuenta } = await ana.conectada();
  assert.equal(cuenta, CUENTA[red]);
  const suya = { red, cuenta, ...(await seQuita(ana.tienda)) };
  pasos.length = 0;
  ana.meta.peticiones.length = 0;
  return {
    ...ana, pasos, cambia,
    /** Lo que se le ensena. */
    enEstado: (estado: string, permisos: string[] = []) =>
      ({ conexion: { ...suya, estado, permisos, ...(estado === "desconectado" ? { siguenHasta: siguenHasta() } : {}) } }),
    /** De donde se quitan sus avisos en Meta. */
    cuenta: ana.cuentas[0]!.avisosEn,
    /** Lo que se dijo de mas en Sentry: lo que fallo, y las cuentas a las que hay que quitarles los avisos a mano. */
    enSentry: () => ({
      fallos: ana.avisosDeSentry(),
      aMano: ana.vicino.sentry.captureMessage.llamadas.map(([, contexto]) => contexto as { level: string; tags: Fila; extra: Fila }),
    }),
    seSolto: async () => {
      const [{ conexion }, llaves] = [await canalDe(ana.tienda), await llavesDe(ana.tienda)];
      assert.equal(conexion, "desconectada");
      assert.deepEqual(llaves.at(-1), { estado: "retirada", retirada_por: "desconectada", llave_cifrada: null });
    },
  };
}
const SIN_NADA = { fallos: [], aMano: [] };

test("primero se le pide a Meta que deje de avisar y después se suelta en la base", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    assert.ok(ana.meta.avisos.has(ana.cuenta));
    assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"));

    assert.deepEqual(ana.pasos, {
      // Los de una pagina los quita la app con su token: la llave de la tienda ni se abre. Antes se mira si alguien mas la usa.
      messenger: ["canales_meta (authenticated)", "canales_meta (service_role)", `Meta: DELETE /${ana.cuenta}/subscribed_apps`, "desconectar_mi_red (authenticated)"],
      instagram: ["canales_meta (authenticated)", "leer_llave_de_red (service_role)", `Meta: DELETE /${ana.cuenta}/subscribed_apps`, "desconectar_mi_red (authenticated)"],
      whatsapp: [
        "canales_meta (authenticated)", "leer_llave_de_red (service_role)", `${SI_LA_USA_OTRA} (service_role)`, `Meta: DELETE /${ana.cuenta}/subscribed_apps`,
        "desconectar_mi_red (authenticated)",
      ],
    }[red]);
    const [pedida] = ana.meta.peticiones;
    assert.deepEqual([pedida!.bearer, pedida!.conLimite, pedida!.sinGuardar], [red === "messenger" ? EL_TOKEN_DE_LA_APP : ana.meta.llave, true, true]);
    assert.equal(ana.meta.avisos.size, 0);
    await ana.seSolto();
    assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas.at(-1)], [ana.enEstado("desconectado").conexion, "/vender/redes"]);
    assert.deepEqual(ana.enSentry(), SIN_NADA);
    ana.sinRastro();
  }
});

test("después se puede volver a conectar, y vuelve a recibir", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    await ana.desconectar();
    assert.deepEqual(await ana.conectada(), ana.enEstado("conectado", LOS_DOS).conexion);
    assert.ok(ana.meta.avisos.has(ana.cuenta));
    assert.deepEqual((await llavesDe(ana.tienda)).map(({ estado }) => estado), ["retirada", "activa"]);
  }
});

test("si Meta no contesta o no quiere, se suelta igual, y queda qué cuenta es para quitarle los avisos a mano", async () => {
  const COMO: Array<[que: string, contesta: (llave: string) => Response | Error, codigo: string]> = [
    ["no contesta", (llave) => new TypeError(`fetch https://graph.facebook.com/?access_token=${llave}`), "sin_codigo"],
    ["se cae", () => new Response("<html>", { status: 502 }), "sin_codigo"],
    ["dice que no", (llave) => errorDeMeta(100, { mensaje: `Malformed ${llave}` }), "100"],
    ["va muy rápido", () => errorDeMeta(80001), "80001"],
    ["rechaza la llave", (llave) => errorDeMeta(190, { mensaje: llave }), "-4"],
    ["no lo confirma", () => Response.json({ success: false }), "sin_codigo"],
    ["no quita los de los mensajes", () => Response.json({ success: true, messaging_success: false }), "sin_codigo"],
    ["contesta otra cosa", () => new Response("<html>"), "sin_codigo"],
  ];
  for (const red of CON_META) {
    for (const [que, contesta, codigo] of COMO) {
      const ana = await conCuenta({ red });
      ana.cambia.enMeta = ({ bearer }) => contesta(bearer!);
      assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"), `${red}: ${que}`);
      await ana.seSolto();
      const { fallos, aMano } = ana.enSentry();
      assert.deepEqual(fallos, [], que);
      assert.deepEqual(aMano, [{ level: "warning", tags: { action: "apagarAvisos", red, paso: "quitar", codigo }, extra: { cuentaEnMeta: ana.cuenta } }], que);
      ana.sinRastro();
    }
  }
});

test("lo que falta de VICINO tampoco impide soltarla", async () => {
  // Es la misma app: sin el App Secret de las otras dos vale el de WhatsApp.
  const SIN_SECRETO = { META_APP_SECRET: "", WHATSAPP_APP_SECRET: "" };
  for (const [red, env, paso, codigo] of [
    ["messenger", { META_APP_ID: "" }, "configurar", "sin_codigo"],
    ["messenger", SIN_SECRETO, "configurar", "sin_codigo"],
    ["instagram", SIN_SECRETO, "llave", "-1"],
    ["instagram", { REDES_LLAVE_MAESTRA_1: "" }, "llave", "-1"],
    ["whatsapp", { WHATSAPP_APP_SECRET: "" }, "llave", "-1"],
    ["whatsapp", { REDES_LLAVE_MAESTRA_1: "" }, "llave", "-1"],
  ] as const) {
    const ana = await conCuenta({ red });
    const aMedias = await encender(db, cofre, { env, meta: ana.meta });
    const respuesta = await aMedias.enMisRedes(ana.navegador, (a) => a.desconectarConexion(red));
    assert.deepEqual(respuesta, ana.enEstado("desconectado"), Object.keys(env)[0]);
    assert.deepEqual(ana.meta.peticiones, []);
    await ana.seSolto();
    assert.deepEqual(aMedias.sentry.captureMessage.llamadas.map(([, contexto]) => contexto), [
      { level: "warning", tags: { action: "apagarAvisos", red, paso, codigo }, extra: { cuentaEnMeta: ana.cuenta } }]);
    ana.sinRastro(aMedias);
  }
});

test("una cuenta que Meta ya había rechazado también se suelta", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    ana.cambia.enMeta = () => errorDeMeta(190);
    assert.deepEqual(await ana.comprobar(), ana.enEstado("reconectar"));
    ana.cambia.enMeta = undefined;
    ana.pasos.length = 0;
    assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"));
    assert.equal((await canalDe(ana.tienda)).conexion, "desconectada");
    // Sin llave, los de un Instagram o un WhatsApp ya no hay con que quitarlos: se dice cual es. Los de una pagina no la necesitan.
    const { aMano } = ana.enSentry();
    assert.deepEqual(aMano.map(({ tags }) => [tags.paso, tags.codigo]), red === "messenger" ? [] : [["llave", "-3"]]);
    assert.equal(ana.pasos.filter((paso) => paso.startsWith("Meta")).length, red === "messenger" ? 1 : 0);
  }
});

/** Un Instagram que conecto el equipo por esa pagina, que es de una sola tienda: en la tabla puede haber de otra. */
async function instagramPorLaPagina(tienda: string, pagina: string): Promise<string> {
  const [{ id }] = await filas<{ id: string }>(
    "insert into public.canales_meta (negocio_id, plataforma, cuenta_id, pagina_id, conectado_por) values ($1, 'instagram', $2, $3, $4) returning id",
    [tienda, idDeMeta(), pagina, ADMIN]) as [{ id: string }];
  return id;
}

test("no se apagan los avisos de una página que otra cuenta todavía usa, sea de quien sea", async () => {
  const deQuien = { "de la misma tienda": async (ana: string) => ana, "de otra tienda": () => nuevaTienda(db, { nombre: "Beto" }) };
  for (const [caso, tiendaDe] of Object.entries(deQuien)) {
    for (const enPausa of [false, true]) {
      const ana = await conCuenta();
      const otra = await instagramPorLaPagina(await tiendaDe(ana.tienda), ana.cuenta);
      if (enPausa) await llamar(db, "authenticated", ADMIN, "cambiar_estado_canal_meta", { p_canal_id: otra, p_activo: false });
      assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"), caso);
      assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.cuenta)], [[], true], caso);
      assert.deepEqual(ana.enSentry(), SIN_NADA, "no hay nada que quitar a mano");
      assert.equal((await filas("select conexion from public.canales_meta where id = $1", [otra]))[0]!.conexion, "bien");
    }
  }
});

test("si la otra cuenta de esa página ya está soltada, sí se apagan", async () => {
  const ana = await conCuenta();
  const otra = await instagramPorLaPagina(ana.tienda, ana.cuenta);
  await filas("update public.canales_meta set origen = 'vendedor', conexion = 'desconectada' where id = $1", [otra]);
  await ana.vicino.enMisRedes(ana.navegador, (a) => a.desconectarConexion("messenger"));
  assert.deepEqual(ana.meta.pedidas(), [`DELETE /${ana.cuenta}/subscribed_apps`]);
});

test("si no se puede saber quién más usa la página, sus avisos se dejan y queda cuál es", async () => {
  const ana = await conCuenta();
  ana.cambia.enLaBase = (que, papel) => (que === "canales_meta" && papel === "service_role" ? sinBase() : undefined);
  assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"));
  assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.cuenta)], [[], true]);
  assert.deepEqual(ana.enSentry().aMano, [
    { level: "warning", tags: { action: "apagarAvisos", red: "messenger", paso: "compartida", codigo: "57P01" }, extra: { cuentaEnMeta: ana.cuenta } }]);
});

/** Otra tienda con otro numero de esa misma cuenta de WhatsApp. */
async function otroNumeroDe(suCuenta: string, deQuien: "su tienda" | "el equipo"): Promise<string> {
  const beto = await nuevaTienda(db, { nombre: "Beto" });
  if (deQuien === "el equipo") await conectaElEquipo("whatsapp", beto, { id: idDeMeta(), avisosEn: suCuenta });
  else await pasosEn(db, cofre).conectar(beto, "whatsapp", telefono(suCuenta));
  return beto;
}

test("no se quitan los avisos de una cuenta de WhatsApp que otra tienda todavía usa, la haya conectado ella o el equipo", async () => {
  for (const deQuien of ["su tienda", "el equipo"] as const) {
    for (const enPausa of [false, true]) {
      const caso = `la conectó ${deQuien}${enPausa ? ", y está en pausa" : ""}`;
      const ana = await conCuenta({ red: "whatsapp" });
      const beto = await otroNumeroDe(ana.cuenta, deQuien);
      if (enPausa) await pausaElEquipo("whatsapp", (await canalDe(beto)).id);
      const deBeto = await canalDe(beto);
      assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"), caso);
      await ana.seSolto();
      assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.cuenta)], [[], true], caso);
      assert.deepEqual(ana.enSentry(), SIN_NADA, "no hay nada que quitar a mano");
      assert.deepEqual(await canalDe(beto), deBeto, caso);
    }
  }
});

test("si la otra tienda ya soltó el suyo, los de esa cuenta de WhatsApp sí se quitan", async () => {
  const ana = await conCuenta({ red: "whatsapp" });
  const beto = await otroNumeroDe(ana.cuenta, "su tienda");
  await pasosEn(db, cofre).desconectar(beto, "whatsapp", (await canalDe(beto)).id);
  await ana.desconectar();
  assert.deepEqual([ana.meta.pedidas(), ana.meta.avisos.size], [[`DELETE /${ana.cuenta}/subscribed_apps`], 0]);
});

test("si no se puede saber quién más usa una cuenta de WhatsApp, sus avisos se dejan y queda cuál es", async () => {
  const ana = await conCuenta({ red: "whatsapp" });
  ana.cambia.enLaBase = (que) => (que === SI_LA_USA_OTRA ? sinBase() : undefined);
  assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"));
  await ana.seSolto();
  assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.cuenta)], [[], true]);
  assert.deepEqual(ana.enSentry(), {
    fallos: [], aMano: [{ level: "warning", tags: { action: "apagarAvisos", red: "whatsapp", paso: "compartida", codigo: "57P01" }, extra: { cuentaEnMeta: ana.cuenta } }],
  });
});

test("si la base falla se dice, y la cuenta se queda como estaba: conectada y recibiendo", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    ana.cambia.enLaBase = (que) => (que === TABLA[red] ? sinBase() : undefined);
    assert.deepEqual(await ana.desconectar(), { error: `No pudimos desconectar ${NOMBRE[red]}. Inténtalo de nuevo en un momento.` });
    assert.deepEqual(ana.meta.peticiones, [], "sin saber qué cuenta es, no se le pide nada a Meta");

    ana.cambia.enLaBase = (que) => (que === "desconectar_mi_red" ? sinBase() : undefined);
    // La base pudo soltarla y perderse la respuesta: no se asegura que no.
    assert.deepEqual(await ana.desconectar(), { error: `No sabemos si ${NOMBRE[red]} se desconectó. Inténtalo de nuevo en un momento.` });
    assert.ok(ana.meta.avisos.has(ana.cuenta), "sus avisos se vuelven a prender");
    ana.cambia.enLaBase = undefined;
    assert.deepEqual(await ana.enPantalla(), ana.enEstado("conectado", LOS_DOS).conexion);
    assert.equal((await llavesDe(ana.tienda)).at(-1)!.estado, "activa");
    assert.deepEqual(ana.enSentry(), { fallos: Array(2).fill({ action: "viaje-de-redes", paso: "desconectar", codigo: "57P01" }), aMano: [] });

    // Y al repetirlo se puede.
    assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"));
    ana.sinRastro();
  }
});

test("si la base la soltó y solo se perdió la respuesta, no se vuelven a prender", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    const { id } = await canalDe(ana.tienda);
    ana.cambia.enLaBase = async (que) => {
      if (que !== "desconectar_mi_red") return undefined;
      await llamar(db, "authenticated", ana.tienda, que, { p_red: red, p_canal_id: id });
      return sinBase();
    };
    assert.ok("error" in (await ana.desconectar()));
    assert.deepEqual(ana.meta.pedidas(), [`DELETE /${ana.cuenta}/subscribed_apps`]);
    assert.equal(ana.meta.avisos.size, 0);
    assert.deepEqual(await ana.enPantalla(), ana.enEstado("desconectado").conexion);
  }
});

test("dos toques a la vez, o soltar lo ya soltado, contestan igual", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    const dos = await ana.vicino.enMisRedes(ana.navegador, (a) => Promise.all([a.desconectarConexion(red), a.desconectarConexion(red)]));
    assert.deepEqual(dos, [ana.enEstado("desconectado"), ana.enEstado("desconectado")]);
    await ana.seSolto();
    ana.pasos.length = 0;
    assert.deepEqual(await ana.desconectar(), ana.enEstado("desconectado"));
    assert.deepEqual(ana.pasos, ["canales_meta (authenticated)"], "ya soltada, no se le pide nada a Meta ni a la base");
  }
});

test("una tienda no puede soltar la de otra, ni diciendo cuál es", async () => {
  for (const red of CON_META) {
    const [ana, beto] = [await conCuenta({ red }), await preparar({ red })];
    assert.deepEqual(await beto.desconectar(), nada(red));
    // Quien administra puede leer las de todos, y desde aqui tampoco suelta ninguna.
    const administra = new Navegador("web");
    administra.entrar(ADMIN);
    assert.deepEqual(await ana.desconectar(administra), nada(red));
    const { id } = await canalDe(ana.tienda);
    for (const rara of [id, { red, canal: id }, [red], ana.cuenta, "", null, "facebook"]) {
      assert.deepEqual(await beto.desconectar(beto.navegador, rara), { error: "Esa red no se puede desconectar." });
    }
    assert.equal((await canalDe(ana.tienda)).conexion, "bien");
    assert.ok(ana.meta.avisos.has(ana.cuenta));
    assert.deepEqual([ana.meta.peticiones, beto.meta.peticiones], [[], []]);
  }
});

test("la que conectó el equipo se le pide al equipo", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    await conectaElEquipo(red, ana.tienda, ana.cuentas[0]!, CUENTA[red]);
    assert.deepEqual(await ana.desconectar(), { error: "Esta cuenta la conectó el equipo de VICINO. Si quieres quitarla, escríbenos." });
    assert.deepEqual([ana.meta.peticiones, (await canalDe(ana.tienda)).conexion], [[], "bien"]);
  }
});

test("con la cuenta suspendida o en pausa también se suelta", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    await db.query("update public.profiles set is_hidden = true where id = $1", [ana.tienda]);
    await pausaElEquipo(red, (await canalDe(ana.tienda)).id);
    // En pausa no la puede quitar: no viene cual es.
    const { paraQuitar: _, ...sinQuitar } = ana.enEstado("desconectado").conexion;
    assert.deepEqual(await ana.desconectar(), { conexion: sinQuitar });
    await ana.seSolto();
  }
});

test("sin sesión o yendo muy rápido no pasa nada, y se dice", async () => {
  const ana = await conCuenta();
  assert.deepEqual(await ana.desconectar(new Navegador("web")), { error: "Necesitas iniciar sesión." });
  const frenado = await encender(db, cofre, { meta: ana.meta, frenado: () => true });
  assert.deepEqual(await frenado.enMisRedes(ana.navegador, (a) => a.desconectarConexion("messenger")), { error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo." });
  assert.deepEqual([ana.meta.peticiones, (await canalDe(ana.tienda)).conexion], [[], "bien"]);
});

test("apagada la bandera no se conecta nada, pero lo que ya se conectó se puede comprobar y soltar", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    const apagada = await encender(db, cofre, { bandera: "0", meta: ana.meta });
    const conEllaApagada = <T>(accion: Parameters<typeof apagada.enMisRedes<T>>[1], quien = ana.navegador) => apagada.enMisRedes(quien, accion);

    await assert.rejects(conEllaApagada((a) => a.empezarConexion(red)), NO_EXISTE);
    await assert.rejects(conEllaApagada((a) => a.verConexion(cofre.generarPase())), NO_EXISTE);
    await assert.rejects(conEllaApagada((a) => a.confirmarConexion(cofre.generarPase(), ana.cuenta)), NO_EXISTE);
    assert.deepEqual(await conEllaApagada((a) => a.comprobarConexion(red)), ana.enEstado("conectado", LOS_DOS));
    assert.deepEqual(await conEllaApagada((a) => a.desconectarConexion(red)), ana.enEstado("desconectado"));
    await ana.seSolto();
    assert.equal(ana.meta.avisos.size, 0);
    // Ya suelta, la pantalla sigue ahi: es donde se lee que quedo desconectada.
    assert.deepEqual(await conEllaApagada((a) => a.desconectarConexion(red)), ana.enEstado("desconectado"));

    // Para quien no conecto nada, no existe: ni con una del equipo.
    const [sinNada, conUnaDelEquipo] = [await preparar({ red }), await preparar({ red })];
    await conectaElEquipo(red, conUnaDelEquipo.tienda, conUnaDelEquipo.cuentas[0]!);
    for (const quien of [sinNada.navegador, conUnaDelEquipo.navegador, new Navegador("web")]) {
      await assert.rejects(conEllaApagada((a) => a.comprobarConexion(red), quien), NO_EXISTE);
      await assert.rejects(conEllaApagada((a) => a.desconectarConexion(red), quien), NO_EXISTE);
    }
    ana.sinRastro(apagada);
  }
});

/** Meta contesta con la llave dentro. */
const REPITE: Array<(llave: string) => Response | Error> = [
  (llave) => errorDeMeta(190, { mensaje: llave }),
  (llave) => new TypeError(`fetch https://graph.facebook.com/me?access_token=${llave}`),
  (llave) => Response.json({ id: llave, success: llave, data: [{ id: llave }] }),
];

test("la llave no sale en ningún lado al soltar, aunque Meta la repita y además falle la base", async () => {
  for (const red of CON_META) {
    for (const repite of REPITE) {
      for (const laBaseFalla of [false, true]) {
        const ana = await conCuenta({ red });
        ana.cambia.enMeta = (peticion: PeticionAMeta) => (DE_LOS_AVISOS(peticion) ? repite(peticion.bearer!) : undefined);
        if (laBaseFalla) ana.cambia.enLaBase = (que) => (que === "desconectar_mi_red" ? sinBase() : undefined);
        const respuesta = await ana.desconectar();
        assert.equal("error" in respuesta, laBaseFalla);
        ana.sinRastro();
      }
    }
  }
});

// --- Borrar la cuenta de VICINO ---

type ConCuenta = Awaited<ReturnType<typeof conCuenta>>;
/** La funcion de Supabase que borra: con el perfil se va todo lo suyo, tambien sus llaves. */
const borra = (ana: ConCuenta, contesta = () => Response.json({ success: true })) => async () => {
  ana.pasos.push("delete-account");
  await db.query("delete from public.profiles where id = $1", [ana.tienda]);
  return contesta();
};
const aMano = (red: RedConMeta, paso: string, codigo: string, cuentaEnMeta: string) =>
  ({ level: "warning", tags: { action: "apagarAvisos", red, paso, codigo }, extra: { cuentaEnMeta } });

test("al borrar la cuenta de VICINO, su llave se abre antes y Meta deja de avisar ya con la baja contestada", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    const { respuesta, despues } = await ana.vicino.darDeBaja(ana.navegador, borra(ana));
    assert.equal(respuesta.status, 200);
    assert.equal(ana.meta.peticiones.length, 0, "la respuesta no espera a Meta");
    assert.deepEqual(await llavesDe(ana.tienda), [], "en la base ya no queda su llave");
    await despues();
    const seLePide = `Meta: DELETE /${ana.cuenta}/subscribed_apps`;
    assert.deepEqual(ana.pasos, {
      messenger: ["canales_meta (authenticated)", "delete-account", "canales_meta (service_role)", seLePide],
      instagram: ["canales_meta (authenticated)", "leer_llave_de_red (service_role)", "delete-account", seLePide],
      whatsapp: ["canales_meta (authenticated)", "leer_llave_de_red (service_role)", "delete-account", `${SI_LA_USA_OTRA} (service_role)`, seLePide],
    }[red]);
    assert.equal(ana.meta.peticiones[0]!.bearer, red === "messenger" ? EL_TOKEN_DE_LA_APP : ana.meta.llave);
    assert.equal(ana.meta.avisos.size, 0);
    assert.deepEqual(ana.enSentry(), SIN_NADA);
    ana.sinRastro();
  }
});

test("si su llave no abre, la cuenta se borra igual y queda de cuál quitar los avisos a mano", async () => {
  const CASOS: Array<[caso: string, servidor: OpcionesDelServidor, codigo: string, paso?: string]> = [
    ["falta la clave maestra", { env: { REDES_LLAVE_MAESTRA_1: "" } }, "-1", "abrir"],
    ["la base no contesta", { alLlamar: (que) => (que === "leer_llave_de_red" ? sinBase() : undefined) }, "sin_codigo", "leer"],
    ["Meta ya la había rechazado", { alLlamar: (que) => (que === "leer_llave_de_red" ? null : undefined) }, "-3"],
  ];
  for (const red of ["instagram", "whatsapp"] as const) for (const [caso, servidor, codigo, paso] of CASOS) {
    const ana = await conCuenta({ red });
    const otro = await encender(db, cofre, { ...servidor, meta: ana.meta });
    const { respuesta, despues } = await otro.darDeBaja(ana.navegador, borra(ana));
    assert.equal(respuesta.status, 200, caso);
    await despues();
    assert.deepEqual(ana.meta.peticiones, [], caso);
    assert.deepEqual(otro.sentry.captureMessage.llamadas.map(([, contexto]) => contexto), [aMano(red, "llave", codigo, ana.cuenta)], caso);
    assert.deepEqual(otro.sentry.captureException.llamadas.map(([, contexto]) => contexto!.tags), paso ? [{ action: "llaveDeCanal", red, paso }] : [], caso);
    assert.equal(otro.sentry.flush.llamadas.length, 1, "corre ya contestada la baja: Sentry no lo manda solo");
    ana.sinRastro(otro);
  }
});

test("si no se pueden leer sus cuentas, la cuenta se borra igual", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    ana.cambia.enLaBase = (que) => (que === TABLA[red] ? sinBase() : undefined);
    const { respuesta, despues } = await ana.vicino.darDeBaja(ana.navegador, borra(ana));
    await despues();
    assert.equal(respuesta.status, 200);
    assert.deepEqual([ana.pasos, ana.meta.peticiones], [["canales_meta (authenticated)", "delete-account"], []]);
    assert.deepEqual(ana.enSentry(), { fallos: [{ action: "account/delete", step: "paginas_meta" }], aMano: [] });
  }
});

test("si Meta no quiere quitarlos, la cuenta ya se borró y queda cuál es, sin la llave", async () => {
  for (const red of CON_META) {
    for (const [i, repite] of REPITE.entries()) {
      const ana = await conCuenta({ red });
      ana.cambia.enMeta = (peticion) => repite(peticion.bearer!);
      const { respuesta, despues } = await ana.vicino.darDeBaja(ana.navegador, borra(ana));
      await despues();
      assert.equal(respuesta.status, 200);
      assert.deepEqual(ana.enSentry(), { fallos: [], aMano: [aMano(red, "quitar", i === 0 ? "-4" : "sin_codigo", ana.cuenta)] });
      ana.sinRastro();
    }
  }
});

test("si la cuenta no se borró, sus avisos siguen; si no se supo, queda de qué cuentas eran", async () => {
  const noBorra = (status: number, cuerpo: Fila) => async () => Response.json(cuerpo, { status });
  for (const red of CON_META) {
    for (const [caso, funcion, queda] of [
      ["tiene pagos vivos", noBorra(409, { code: "cuenta_con_ordenes" }), false],
      ["hay que identificarse", noBorra(403, { code: "identidad_requerida" }), false],
      ["contesta un error sin código", noBorra(500, { error: "algo falló" }), true],
      ["no contesta", async () => { throw new TypeError("fetch failed"); }, true],
    ] as const) {
      const ana = await conCuenta({ red });
      const { respuesta, despues } = await ana.vicino.darDeBaja(ana.navegador, funcion);
      await despues();
      assert.notEqual(respuesta.status, 200);
      assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.cuenta)], [[], true], caso);
      assert.deepEqual(ana.vicino.sentry.captureException.llamadas.map(([, contexto]) => (contexto!.extra as Fila).cuentasDeMeta), queda ? [[ana.cuenta]] : [], caso);
      ana.sinRastro();
    }
  }
});

test("si la cuenta quedó a medio borrar, también se le pide a Meta: sus datos ya no están", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    const { respuesta, despues } = await ana.vicino.darDeBaja(ana.navegador, borra(ana, () => Response.json({ code: "auth_delete_failed" }, { status: 500 })));
    await despues();
    assert.deepEqual([respuesta.status, ana.meta.pedidas()], [500, [`DELETE /${ana.cuenta}/subscribed_apps`]]);
  }
});

test("al borrar la cuenta, lo que ya soltó no se vuelve a pedir, y la página o la cuenta de WhatsApp que usa otra tienda se queda", async () => {
  for (const red of CON_META) {
    const ana = await conCuenta({ red });
    await ana.desconectar();
    ana.meta.peticiones.length = 0;
    await (await ana.vicino.darDeBaja(ana.navegador, borra(ana))).despues();
    assert.deepEqual([ana.meta.peticiones, ana.enSentry()], [[], SIN_NADA]);
  }
  for (const [red, laUsaOtra] of [
    ["messenger", async (pagina: string) => instagramPorLaPagina(await nuevaTienda(db, { nombre: "Beto" }), pagina)],
    ["whatsapp", (suCuenta: string) => otroNumeroDe(suCuenta, "su tienda")],
  ] as const) {
    const ana = await conCuenta({ red });
    await laUsaOtra(ana.cuenta);
    await (await ana.vicino.darDeBaja(ana.navegador, borra(ana))).despues();
    assert.deepEqual([ana.meta.peticiones, ana.meta.avisos.has(ana.cuenta), ana.enSentry()], [[], true, SIN_NADA], red);
  }
});

test("con cualquiera de las tres banderas encendida se le pide a Meta; apagadas las tres, no se consulta nada", async () => {
  for (const [bandera, bandeja, bandejaDeWhatsApp] of [["1", "0", "0"], ["0", "1", "0"], ["0", "0", "1"], ["0", "0", "0"]] as const) {
    for (const red of ["messenger", "whatsapp"] as const) {
      const ana = await conCuenta({ red });
      const otro = await encender(db, cofre, { bandera, meta: ana.meta });
      const { respuesta, despues } = await otro.darDeBaja(ana.navegador, borra(ana), { bandeja, bandejaDeWhatsApp });
      await despues();
      assert.equal(respuesta.status, 200);
      const seConsulta = [bandera, bandeja, bandejaDeWhatsApp].includes("1");
      assert.deepEqual(ana.meta.pedidas(), seConsulta ? [`DELETE /${ana.cuenta}/subscribed_apps`] : [], `${red}: ${bandera}, ${bandeja} y ${bandejaDeWhatsApp}`);
    }
  }
});
