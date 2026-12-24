// PostgreSQL en WASM, sin red, cuentas ni llaves reales: el navegador y Meta son fingidos.
//
// Conectar Messenger o Instagram hasta recibir sus mensajes: la ventana de Meta, el canje, confirmar, prender los avisos y
// volver a comprobar; y en Instagram, que llegue un mensaje y se conteste. El proxy, las rutas, las acciones, lo que habla
// con Meta y la base son los de verdad (scripts/lib/viaje-de-redes.ts); el Meta de mentira contesta por direccion
// (apps/web/lib/pruebas/meta-falso.ts).
//
//   pnpm exec tsx scripts/test-conectar-con-meta.ts
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  PERMISOS_DE_MESSENGER, TAREAS, deCuentaPersonal, errorDeMeta, metaFalso, relojDeMentira,
  type InstagramFalso, type OpcionesDeMeta, type PaginaFalsa, type PeticionAMeta,
} from "../apps/web/lib/pruebas/meta-falso";
import { contestarEnElChat } from "./lib/contestar-en-el-chat";
import { aplicar } from "./lib/pglite-moderacion";
import {
  ADMIN, MIGRACION, SOLTAR, TEXTOS, avisoDeInstagram, cargarCofre, como, crearBaseDeRedes, entorno, idDeMeta, llamar, nuevaTienda, type Cofre, type Fila,
} from "./lib/pglite-redes";
import { CONECTAR, CONFIGURADO, Navegador, boletoDe, comprobanteDe, conEntorno, encender, regresoDe, textoDe, type OpcionesDelServidor } from "./lib/viaje-de-redes";

let db: PGlite;
let cofre: Cofre;
const consola: unknown[] = [];
/** Todo lo que lleva algo, tambien lo que JSON se calla: el texto, la pila y la causa de un error. */
const escribir = (algo: unknown): string => JSON.stringify(algo, (_clave, valor: unknown) =>
  valor instanceof Error ? { ...valor, texto: String(valor), pila: valor.stack, causa: valor.cause } : valor instanceof Map ? [...valor] : valor) ?? "";

before(async () => {
  for (const nivel of ["log", "info", "warn", "error", "debug"] as const) mock.method(console, nivel, (...que: unknown[]) => { consola.push(que); });
  db = await crearBaseDeRedes();
  for (const migracion of [MIGRACION, SOLTAR]) await aplicar(db, migracion);
  cofre = await cargarCofre();
});
after(async () => {
  mock.restoreAll();
  await db?.close();
});

const filas = async <T = Fila>(sql: string, valores: unknown[] = []) => (await db.query<T>(sql, valores)).rows;
const canalesDe = (tienda: string) => filas("select plataforma, cuenta_id, pagina_id, nombre_mostrado, estado, origen, conexion from public.canales_meta where negocio_id = $1", [tienda]);
const llavesDe = (tienda: string) => filas<{ estado: string; retirada_por: string | null; llave_cifrada: string | null }>(
  "select estado, retirada_por, llave_cifrada from redes_privadas.llaves where negocio_id = $1 order by created_at", [tienda]);
const finalDe = async (tienda: string) => (await filas("select paso, motivo from redes_privadas.intentos where negocio_id = $1 order by created_at desc limit 1", [tienda]))[0];

const nuevaPagina = (name = "Panadería Ana"): PaginaFalsa => ({ id: idDeMeta(), name, tasks: TAREAS });
const nuevoInstagram = (username = "panaderia.ana"): InstagramFalso => ({ id: idDeMeta(), username });

/** Las que ya se conectan con Meta. */
const CON_META = ["messenger", "instagram"] as const;
interface Escena { red?: (typeof CON_META)[number]; deMeta?: Partial<OpcionesDeMeta>; servidor?: OpcionesDelServidor }

/** Una tienda, su navegador, su Meta y VICINO encendido. `escena.enSuLugar` cambia lo que contesta Meta sobre la marcha. */
async function preparar({ red = "messenger", deMeta = {}, servidor = {} }: Escena = {}) {
  const enVivo: { enSuLugar?: (peticion: PeticionAMeta) => Response | Error | undefined } = {};
  const suyas = red === "instagram" ? { instagram: deMeta.instagram ?? [nuevoInstagram()] } : { paginas: deMeta.paginas ?? [nuevaPagina()] };
  /** Las cuentas que compartio en Meta. */
  const cuentas: ReadonlyArray<{ id: string }> = suyas.instagram ?? suyas.paginas;
  const meta = metaFalso({
    app: CONFIGURADO.META_APP_ID, secreto: CONFIGURADO.META_APP_SECRET, regreso: `${CONECTAR}/api/redes/vuelta`,
    enSuLugar: (peticion) => enVivo.enSuLugar?.(peticion), ...deMeta, ...suyas,
  });
  const vicino = await encender(db, cofre, { ...servidor, meta });
  const tienda = await nuevaTienda(db, { nombre: "Ana", negocio: "Panadería Ana" });
  const navegador = new Navegador("web");
  navegador.entrar(tienda);

  /** «Conectar» hasta la ventana de Meta. */
  async function hastaMeta(quien = navegador) {
    const respuesta = await vicino.enMisRedes(quien, (a) => a.empezarConexion(red));
    assert.ok("irA" in respuesta, JSON.stringify(respuesta));
    const boleto = boletoDe(respuesta.irA);
    const cambio = await vicino.pedir(quien, `${CONECTAR}/api/redes/boleto`, { metodo: "POST", cuerpo: JSON.stringify({ boleto }), desde: `${CONECTAR}/conectar/${red}` });
    assert.equal(cambio.status, 200);
    return { estado: cofre.huellaDePase(boleto), destino: ((await cambio.json()) as { destino: string | null }).destino };
  }
  /** La persona decide en esa ventana y Meta la regresa. */
  const volver = (estado: string, resultado = `code=${meta.nuevoCodigo()}`, quien = navegador) =>
    vicino.visitar(quien, `${CONECTAR}/api/redes/vuelta?state=${estado}&${resultado}`, { desde: "https://www.facebook.com/" });
  const hastaListo = async (quien = navegador) => comprobanteDe((await volver((await hastaMeta(quien)).estado, undefined, quien)).html);
  const confirmar = (comprobante: string, cuenta = cuentas[0]!.id, quien = navegador) => vicino.enMisRedes(quien, (a) => a.confirmarConexion(comprobante, cuenta));
  const comprobar = (quien = navegador, cual: unknown = red) => vicino.enMisRedes(quien, (a) => a.comprobarConexion(cual));

  return {
    meta, vicino, tienda, navegador, cuentas, enVivo, hastaMeta, volver, hastaListo, confirmar, comprobar,
    /** Con su cuenta ya conectada. */
    async conectada() {
      const terminada = await confirmar(await hastaListo());
      assert.ok("conexion" in terminada, JSON.stringify(terminada));
      return terminada.conexion;
    },
    enPantalla: async (quien = navegador) => (await vicino.verMisRedes(quien)).find((una) => una.red === red)!,
    avisosDeSentry: () => vicino.sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: Fila }).tags),
    /** Ninguna llave, ni el App Secret, sale de donde tiene que estar. */
    sinRastro(...navegadores: Navegador[]) {
      const secretos = [...meta.secretas, CONFIGURADO.META_APP_SECRET, entorno(1).REDES_LLAVE_MAESTRA_1];
      const lugares = {
        "lo que recibió el navegador": [navegador, ...navegadores].map(({ recibidas, pedidas, cookies }) => [recibidas, pedidas, cookies]),
        Sentry: [vicino.sentry.captureException.llamadas, vicino.sentry.captureMessage.llamadas],
        consola,
        // El canje si lleva el App Secret: es como lo pide Meta, y lo que ve Sentry de esa direccion va en saneo-graph.test.ts.
        "una dirección de Meta": meta.peticiones.filter(({ url }) => !url.pathname.endsWith("/oauth/access_token")).map(({ url }) => decodeURIComponent(url.href)),
        "la base": vicino.argumentos,
      };
      for (const [lugar, contenido] of Object.entries(lugares)) {
        const escrito = escribir(contenido);
        for (const secreto of secretos) assert.ok(!escrito.includes(secreto) && !escrito.includes(secreto.slice(8, 24)), `${lugar} lleva una llave`);
      }
    },
  };
}
type Preparada = Awaited<ReturnType<typeof preparar>>;

const DE_LOS_AVISOS = ({ url }: PeticionAMeta) => url.pathname.endsWith("/subscribed_apps");
const AVISOS = ["messages", "message_echoes", "message_deliveries", "message_reads", "message_edits", "messaging_postbacks"];
const LOS_DOS = ["ver_cuenta", "mensajes"];

test("de «Conectar» a «Conectado»: la ventana, la llave cifrada, la confirmación y los avisos prendidos", async () => {
  const ana = await preparar({ deMeta: { portafolio: idDeMeta() } });
  const [pagina] = ana.cuentas;
  assert.equal((await ana.enPantalla()).estado, "no_conectado");

  const { estado, destino } = await ana.hastaMeta();
  const ventana = new URL(destino!);
  assert.equal(`${ventana.origin}${ventana.pathname}`, "https://www.facebook.com/v27.0/dialog/oauth");
  assert.deepEqual(Object.fromEntries(ventana.searchParams), {
    client_id: CONFIGURADO.META_APP_ID, config_id: CONFIGURADO.META_LOGIN_CONFIG_MESSENGER, redirect_uri: `${CONECTAR}/api/redes/vuelta`,
    state: estado, response_type: "code",
  });

  const listo = await ana.volver(estado);
  assert.match(textoDe(listo.html), /reciba y conteste los mensajes de Panadería Ana en Messenger/);
  assert.match(regresoDe(listo.html), /^https:\/\/vicinomarket\.com\/vender\/redes#conexion=/);
  const comprobante = comprobanteDe(listo.html);
  assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "messenger", cuentas: [{ id: pagina!.id, nombre: "Panadería Ana" }] });
  // Hasta que la tienda confirma no hay nada conectado, ni avisos.
  assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size, (await llavesDe(ana.tienda))[0]!.estado], [[], 0, "pendiente"]);

  const CONECTADA = { red: "messenger", estado: "conectado", cuenta: "Panadería Ana", permisos: LOS_DOS };
  assert.deepEqual(await ana.confirmar(comprobante), { conexion: CONECTADA });
  assert.deepEqual(await canalesDe(ana.tienda), [
    { plataforma: "messenger", cuenta_id: pagina!.id, pagina_id: pagina!.id, nombre_mostrado: "Panadería Ana", estado: "activo", origen: "vendedor", conexion: "bien" }]);
  assert.deepEqual(ana.meta.avisos.get(pagina!.id), AVISOS);
  assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas], [CONECTADA, ["/vender/redes"]]);

  // Lo guardado es la llave de Meta, y solo se abre con la clave del cofre.
  const [guardada] = await filas<{ id: string; llave_cifrada: string }>("select id, llave_cifrada from redes_privadas.llaves where negocio_id = $1", [ana.tienda]);
  assert.equal(cofre.abrirLlave(guardada!.llave_cifrada, { fila: guardada!.id, tienda: ana.tienda, red: "messenger" }, entorno(1)).revelar(), ana.meta.llave);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("Instagram, de «Conectar» a «Conectado»: con su propia ventana y sin página de Facebook", async () => {
  const ana = await preparar({ red: "instagram" });
  const [cuenta] = ana.cuentas;
  const { estado, destino } = await ana.hastaMeta();
  const ventana = new URL(destino!);
  assert.equal(`${ventana.origin}${ventana.pathname}`, "https://www.facebook.com/v27.0/dialog/oauth");
  assert.deepEqual(Object.fromEntries(ventana.searchParams), {
    client_id: CONFIGURADO.META_APP_ID, config_id: CONFIGURADO.META_LOGIN_CONFIG_INSTAGRAM, redirect_uri: `${CONECTAR}/api/redes/vuelta`,
    state: estado, response_type: "code", prompt: "login",
  });

  const listo = await ana.volver(estado);
  assert.match(textoDe(listo.html), /reciba y conteste los mensajes de @panaderia\.ana en Instagram/);
  const comprobante = comprobanteDe(listo.html);
  assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante)), { red: "instagram", cuentas: [{ id: cuenta!.id, nombre: "@panaderia.ana" }] });
  assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size], [[], 0]);

  const CONECTADA = { red: "instagram", estado: "conectado", cuenta: "@panaderia.ana", permisos: LOS_DOS };
  assert.deepEqual(await ana.confirmar(comprobante), { conexion: CONECTADA });
  // Donde iria la pagina queda la misma cuenta: por ella se contesta.
  assert.deepEqual(await canalesDe(ana.tienda), [
    { plataforma: "instagram", cuenta_id: cuenta!.id, pagina_id: cuenta!.id, nombre_mostrado: "@panaderia.ana", estado: "activo", origen: "vendedor", conexion: "bien" }]);
  assert.deepEqual(ana.meta.avisos.get(cuenta!.id), ["messages", "messaging_postbacks", "messaging_seen"]);
  assert.deepEqual([await ana.enPantalla(), ana.vicino.revalidadas], [CONECTADA, ["/vender/redes"]]);
  assert.ok(ana.meta.peticiones.every(({ bearer }) => bearer === null || bearer === ana.meta.llave), "no se pide la llave de ninguna página");

  const [guardada] = await filas<{ id: string; llave_cifrada: string }>("select id, llave_cifrada from redes_privadas.llaves where negocio_id = $1", [ana.tienda]);
  assert.equal(cofre.abrirLlave(guardada!.llave_cifrada, { fila: guardada!.id, tienda: ana.tienda, red: "instagram" }, entorno(1)).revelar(), ana.meta.llave);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("lo que le escriben a ese Instagram llega a su tienda, y se contesta por la misma cuenta con su llave", async () => {
  const [ana, beto] = [await preparar({ red: "instagram" }), await preparar({ red: "instagram" })];
  for (const suya of [ana, beto]) await suya.conectada();
  const cuenta = ana.cuentas[0]!.id;
  await filas("insert into vault.secrets (name, secret) values ('meta_app_secret', $1)", [CONFIGURADO.META_APP_SECRET]);
  // Meta avisa con el id de la cuenta de Instagram: con ese se encuentra a la tienda, aunque no haya pagina.
  const { firma, cuerpo } = avisoDeInstagram(CONFIGURADO.META_APP_SECRET, cuenta, "mid_prueba_0001");
  const [{ r: recibido }] = await como<{ r: Fila }>(db, "anon", null, "select public.ingerir_webhook_meta($1, $2) as r", [firma, cuerpo]) as [{ r: Fila }];
  assert.deepEqual([recibido.nuevos, recibido.sin_canal], [1, 0], JSON.stringify(recibido));

  const conversacionesDe = (tienda: string) => como<{ id: string }>(db, "authenticated", tienda, "select id from public.conversaciones_meta");
  assert.deepEqual(await conversacionesDe(beto.tienda), []);
  const [conversacion] = await conversacionesDe(ana.tienda);
  assert.ok(conversacion);

  const contestar = (tienda: string) => conEntorno({ ...CONFIGURADO, NEXT_PUBLIC_VICINO_BANDEJA_META: "1", META_GRAPH_VERSION: "v27.0" }, () =>
    contestarEnElChat(db, { tienda, red: "instagram", conversacion: conversacion.id, meta: ana.meta.fetch }));
  const antes = ana.meta.peticiones.length;
  const { resultado, avisos } = await contestar(ana.tienda);
  assert.deepEqual([resultado.ok, avisos], [true, []], JSON.stringify(resultado));
  assert.deepEqual(ana.meta.enviados, [{ desde: cuenta, cuerpo: { recipient: { id: "900000000000001" }, message: { text: "Hola" } } }]);
  assert.deepEqual(ana.meta.pedidas().slice(antes), [`POST /${cuenta}/messages`], "una sola petición: no hay token de página que pedir");
  assert.equal(ana.meta.peticiones.at(-1)!.bearer, ana.meta.llave);
  assert.deepEqual((await contestar(beto.tienda)).resultado, { ok: false, error: "No se encontró la conversación." });

  // Si despues apaga los mensajes en Instagram, lo lee al contestar, y «Mis redes» le dice como prenderlos.
  ana.meta.mensajesApagados.add(cuenta);
  assert.deepEqual((await contestar(ana.tienda)).resultado, { ok: false, error: "Instagram tiene apagado el acceso a mensajes de tu cuenta. En Mis redes te decimos cómo prenderlo." });
  assert.equal((await ana.enPantalla()).estado, "mensajes_apagados");
  ana.meta.mensajesApagados.clear();
  assert.equal((await contestar(ana.tienda)).resultado.ok, true, "sigue con su llave");
  await ana.comprobar();
  assert.equal((await ana.enPantalla()).estado, "conectado");

  // Y si la vuelve personal, ahi puede volver a conectarla.
  ana.meta.personales.add(cuenta);
  assert.deepEqual((await contestar(ana.tienda)).resultado, { ok: false, error: "Tu Instagram es personal. Cámbialo a cuenta profesional en su app y vuelve a conectarlo en Mis redes." });
  assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda)).map(({ estado: guardada }) => guardada)], ["reconectar", ["retirada"]]);
  assert.deepEqual((await contestar(ana.tienda)).resultado, { ok: false, error: "Hay que volver a conectar tu Instagram. Hazlo en Mis redes." });
  assert.equal(ana.meta.enviados.length, 2);
  ana.sinRastro();
});

test("con los mensajes apagados en Instagram queda conectada y lo dice; al prenderlos, «Comprobar de nuevo» la deja bien", async () => {
  const ana = await preparar({ red: "instagram" });
  ana.meta.mensajesApagados.add(ana.cuentas[0]!.id);
  const APAGADA = { red: "instagram", estado: "mensajes_apagados", cuenta: "@panaderia.ana", permisos: LOS_DOS };
  assert.deepEqual(await ana.conectada(), APAGADA);
  assert.deepEqual([await ana.enPantalla(), (await llavesDe(ana.tienda)).map(({ estado }) => estado)], [APAGADA, ["activa"]], "la llave no se tira");
  assert.deepEqual(await ana.comprobar(), { conexion: APAGADA });
  assert.deepEqual(ana.avisosDeSentry(), [], "lo arregla quien vende");

  ana.meta.mensajesApagados.clear();
  const prendida = await ana.comprobar();
  assert.equal("conexion" in prendida && prendida.conexion.estado, "conectado");
  assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda)).length], ["conectado", 1], "con la misma llave");
  ana.sinRastro();
});

test("si ese Instagram resulta personal no queda ninguna llave y lee qué hacer; ya profesional, se vuelve a conectar", async () => {
  const ana = await preparar({ red: "instagram" });
  const PERSONAL = {
    red: "instagram", estado: "reconectar", cuenta: "@panaderia.ana", permisos: [],
    aviso: "Tu Instagram es personal. Cámbialo a cuenta profesional en la app de Instagram y vuelve a intentarlo.",
  };
  ana.meta.personales.add(ana.cuentas[0]!.id);
  assert.deepEqual(await ana.conectada(), PERSONAL);
  assert.deepEqual(await llavesDe(ana.tienda), [{ estado: "retirada", retirada_por: "revocada", llave_cifrada: null }]);
  assert.equal((await ana.enPantalla()).estado, "reconectar");

  ana.meta.personales.clear();
  assert.equal((await ana.conectada()).estado, "conectado");
  // Tambien si la cambio despues de conectarla.
  ana.meta.personales.add(ana.cuentas[0]!.id);
  assert.deepEqual(await ana.comprobar(), { conexion: PERSONAL });
  assert.deepEqual([(await canalesDe(ana.tienda)).length, (await llavesDe(ana.tienda)).map(({ estado }) => estado)], [1, ["retirada", "retirada"]]);
  assert.deepEqual(ana.avisosDeSentry(), []);
  ana.sinRastro();
});

test("con dos cuentas se elige una y solo esa recibe avisos; otra no se puede confirmar, y repetir no rompe nada", async () => {
  for (const [red, deMeta, nombres] of [
    ["messenger", { paginas: [nuevaPagina("Panadería Ana"), nuevaPagina("Café Ana")] }, ["Panadería Ana", "Café Ana"]],
    ["instagram", { instagram: [nuevoInstagram("panaderia.ana"), nuevoInstagram("cafe.ana")] }, ["@panaderia.ana", "@cafe.ana"]],
  ] as Array<[Escena["red"], Escena["deMeta"], string[]]>) {
    const ana = await preparar({ red, deMeta });
    const [una, otra] = ana.cuentas;
    const comprobante = await ana.hastaListo();
    const vista = await ana.vicino.enMisRedes(ana.navegador, (a) => a.verConexion(comprobante));
    assert.deepEqual("cuentas" in vista && vista.cuentas.map(({ nombre }) => nombre), nombres);

    assert.deepEqual(await ana.confirmar(comprobante, idDeMeta()), { error: TEXTOS.noLaCompartiste });
    assert.deepEqual([await canalesDe(ana.tienda), ana.meta.avisos.size], [[], 0]);

    const terminada = await ana.confirmar(comprobante, otra!.id);
    assert.deepEqual("conexion" in terminada && [terminada.conexion.estado, terminada.conexion.cuenta], ["conectado", nombres[1]]);
    assert.deepEqual([...ana.meta.avisos.keys()], [otra!.id]);

    const pedidas = ana.meta.peticiones.length;
    assert.deepEqual(await ana.confirmar(comprobante, otra!.id), { error: TEXTOS.yaNoVale });
    assert.deepEqual(await ana.confirmar(comprobante, una!.id), { error: TEXTOS.yaNoVale });
    assert.equal(ana.meta.peticiones.length, pedidas);
    assert.deepEqual([(await ana.enPantalla()).estado, (await canalesDe(ana.tienda)).length], ["conectado", 1]);
    ana.sinRastro();
  }
});

test("la cuenta de otra tienda no se conecta, y sus avisos no se tocan", async () => {
  for (const [red, deMeta] of [["messenger", { paginas: [nuevaPagina()] }], ["instagram", { instagram: [nuevoInstagram()] }]] as const) {
    const ana = await preparar({ red, deMeta });
    await ana.conectada();
    const beto = await preparar({ red, deMeta });
    assert.deepEqual(await beto.confirmar(await beto.hastaListo()), { error: `${TEXTOS.deOtraTienda} Si es tuya, escríbenos.` });
    assert.deepEqual([beto.meta.avisos.size, await canalesDe(beto.tienda), (await ana.enPantalla()).estado], [0, [], "conectado"], red);
  }
});

test("cada final malo se explica, se guarda con su motivo y no deja llave", async () => {
  const falla = (ruta: RegExp, contesta: () => Response | Error) => ({ enSuLugar: ({ url }: PeticionAMeta) => (ruta.test(url.pathname) ? contesta() : undefined) });
  const FINALES: Array<[caso: string, motivo: string, dice: RegExp, deMeta: Partial<OpcionesDeMeta>, resultado?: string, red?: "instagram"]> = [
    ["canceló", "cancelada", /No se conectó nada/, {}, "error=access_denied&error_reason=user_denied"],
    ["el código ya no vale", "codigo_vencido", /Esto se venció/, {}, "code=inventado"],
    ["le faltó prender los mensajes", "falta_permiso", /Falta un permiso/, { permisos: PERMISOS_DE_MESSENGER.filter((permiso) => permiso !== "pages_messaging") }],
    ["no compartió ninguna página", "sin_cuentas", /No encontramos ninguna página/, { paginas: [] }],
    ["en la que compartió no se puede contestar", "sin_cuentas", /No encontramos ninguna página/, { paginas: [{ ...nuevaPagina(), tasks: ["ANALYZE"] }] }],
    ["Meta no contesta al canjear", "meta_no_responde", /Meta no contestó/, falla(/access_token$/, () => new TypeError("fetch failed"))],
    ["Meta falla al ver los permisos", "meta_no_responde", /Meta no contestó/, falla(/^\/v27\.0$/, () => new Response("<html>", { status: 502 }))],
    ["Meta contesta otra cosa al leer las páginas", "meta_no_responde", /Meta no contestó/, falla(/assigned_pages$/, () => Response.json({ data: "x" }))],
    ["canceló Instagram", "cancelada", /No se conectó nada/, {}, "error=access_denied&error_reason=user_denied", "instagram"],
    ["el código de Instagram ya no vale", "codigo_vencido", /Esto se venció/, {}, "code=inventado", "instagram"],
    ["le faltó prender los mensajes de Instagram", "falta_permiso", /Falta un permiso/, { permisos: ["instagram_basic"] }, undefined, "instagram"],
    ["no aparece ningún Instagram", "sin_cuentas", /ninguna cuenta profesional.*es personal, cámbialo/, { instagram: [] }, undefined, "instagram"],
    ["Meta dice que ese Instagram es personal", "cuenta_personal", /Tu Instagram es personal/, falla(/assigned_instagram_accounts$/, deCuentaPersonal), undefined, "instagram"],
    ["Meta falla al leer las cuentas de Instagram", "meta_no_responde", /Meta no contestó/, falla(/assigned_instagram_accounts$/, () => errorDeMeta(2, { status: 500 })), undefined, "instagram"],
  ];
  for (const [caso, motivo, dice, deMeta, resultado, red] of FINALES) {
    const ana = await preparar({ red, deMeta });
    const { html } = await ana.volver((await ana.hastaMeta()).estado, resultado);
    assert.match(textoDe(html), dice, caso);
    assert.doesNotMatch(html, /conexion=|<form/, caso);
    assert.deepEqual([await finalDe(ana.tienda), await llavesDe(ana.tienda), await canalesDe(ana.tienda)], [{ paso: "fallido", motivo }, [], []], caso);
    ana.sinRastro();
  }
});

test("si Meta contesta despacio la vuelta termina sola: el intento queda cerrado, sin llave, y se puede empezar otro", async (t) => {
  for (const [red, deMeta] of [
    ["messenger", { paginas: Array.from({ length: 12 }, () => nuevaPagina()) }], ["instagram", { instagram: Array.from({ length: 12 }, () => nuevoInstagram()) }],
  ] as const) {
    const ana = await preparar({ red, deMeta: { ...deMeta, porRespuesta: 1 } });
    const reloj = relojDeMentira(t.mock);
    ana.enVivo.enSuLugar = () => { reloj.pasar(5_000); return undefined; };
    const { html } = await ana.volver((await ana.hastaMeta()).estado);
    t.mock.restoreAll();
    assert.match(textoDe(html), /Meta no contestó/, red);
    assert.deepEqual([await finalDe(ana.tienda), await llavesDe(ana.tienda), await canalesDe(ana.tienda)], [{ paso: "fallido", motivo: "meta_no_responde" }, [], []]);

    ana.enVivo.enSuLugar = undefined;
    assert.equal((await ana.conectada()).estado, "conectado", red);
    ana.sinRastro();
  }
});

test("si Meta no contesta al confirmar queda «Conectando…», y Reintentar la termina sin conectar otra vez", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? new TypeError("fetch failed") : undefined);
    assert.equal((await ana.conectada()).estado, "conectando");
    assert.equal((await ana.enPantalla()).estado, "conectando");
    assert.deepEqual(ana.avisosDeSentry(), [{ action: "prenderAvisos", red, paso: "prender", codigo: "sin_codigo" }]);

    assert.deepEqual(await ana.comprobar(), { error: "Meta no contestó. Inténtalo de nuevo en un momento." });
    assert.equal((await ana.enPantalla()).estado, "conectando");
    assert.equal(ana.vicino.revalidadas.length, 1, "sin nada nuevo no se vuelve a leer la pantalla");

    ana.enVivo.enSuLugar = undefined;
    const terminada = await ana.comprobar();
    assert.equal(ana.vicino.revalidadas.length, 2);
    assert.deepEqual("conexion" in terminada && terminada.conexion.estado, "conectado");
    assert.equal((await ana.enPantalla()).estado, "conectado");
    assert.deepEqual((await llavesDe(ana.tienda)).map(({ estado }) => estado), ["activa"], "con la misma llave");
    ana.sinRastro();
  }
});

test("un permiso que se quita se nota al comprobar, y al devolverlo vuelve a estar bien", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    const { cuenta } = await ana.conectada();
    ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? errorDeMeta(200, { status: 403 }) : undefined);
    assert.deepEqual(await ana.comprobar(), { conexion: { red, estado: "falta_permiso", cuenta, permisos: ["ver_cuenta"] } });
    assert.deepEqual([(await ana.enPantalla()).estado, (await llavesDe(ana.tienda))[0]!.estado], ["falta_permiso", "activa"], "la llave se queda");

    ana.enVivo.enSuLugar = undefined;
    await ana.comprobar();
    assert.equal((await ana.enPantalla()).estado, "conectado");
  }
});

test("una llave que Meta rechaza dos veces se tira; volver a conectar la misma cuenta la deja bien", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    const { cuenta } = await ana.conectada();
    ana.enVivo.enSuLugar = ({ bearer }) => (bearer === null ? undefined : errorDeMeta(190, { status: 401 }));
    assert.deepEqual(await ana.comprobar(), { conexion: { red, estado: "reconectar", cuenta, permisos: [] } });
    assert.deepEqual(await llavesDe(ana.tienda), [{ estado: "retirada", retirada_por: "revocada", llave_cifrada: null }]);

    // Ya no hay llave: ni se le pregunta a Meta, ni deja de decir que hay que volver a conectar.
    const pedidas = ana.meta.peticiones.length;
    const otraVez = await ana.comprobar();
    assert.deepEqual(["conexion" in otraVez && otraVez.conexion.estado, ana.meta.peticiones.length], ["reconectar", pedidas]);

    ana.enVivo.enSuLugar = undefined;
    assert.equal((await ana.conectada()).estado, "conectado");
    assert.deepEqual([(await canalesDe(ana.tienda)).length, (await llavesDe(ana.tienda)).map(({ estado }) => estado)], [1, ["retirada", "activa"]]);
    ana.sinRastro();
  }
});

test("la pausa del equipo sigue aunque la tienda compruebe o vuelva a conectar", async () => {
  const ana = await preparar();
  await ana.conectada();
  const [{ id }] = await filas<{ id: string }>("select id from public.canales_meta where negocio_id = $1", [ana.tienda]) as [{ id: string }];
  await llamar(db, "authenticated", ADMIN, "cambiar_estado_canal_meta", { p_canal_id: id, p_activo: false });
  const comprobada = await ana.comprobar();
  assert.equal("conexion" in comprobada && comprobada.conexion.estado, "en_pausa");
  assert.equal((await ana.conectada()).estado, "en_pausa");
  assert.deepEqual((await canalesDe(ana.tienda)).map(({ estado, conexion }) => [estado, conexion]), [["pausado", "bien"]]);
});

test("la que su tienda ya desconectó se queda así: comprobarla no la vuelve a prender", async () => {
  const ana = await preparar();
  await ana.conectada();
  const [{ id }] = await filas<{ id: string }>("select id from public.canales_meta where negocio_id = $1", [ana.tienda]) as [{ id: string }];
  await llamar(db, "authenticated", ana.tienda, "desconectar_mi_red", { p_red: "messenger", p_canal_id: id });
  const pedidas = ana.meta.peticiones.length;
  const comprobada = await ana.comprobar();
  assert.deepEqual(["conexion" in comprobada && comprobada.conexion.estado, ana.meta.peticiones.length], ["desconectado", pedidas]);
});

test("la cuenta que conectó el equipo se ve conectada, y desde aquí no se toca", async () => {
  for (const red of CON_META) {
    const ana = await preparar({ red });
    const cuenta = ana.cuentas[0]!.id;
    // La de Instagram del equipo va por la pagina que tiene vinculada.
    const pagina = red === "instagram" ? idDeMeta() : cuenta;
    await llamar(db, "authenticated", ADMIN, "conectar_canal_meta", { p_negocio_id: ana.tienda, p_plataforma: red, p_cuenta_id: cuenta, p_pagina_id: pagina, p_nombre_mostrado: "Panadería Ana" });
    const antes = await canalesDe(ana.tienda);
    assert.deepEqual([(await ana.enPantalla()).estado, antes[0]!.origen, antes[0]!.pagina_id], ["conectado", "equipo", pagina]);
    assert.deepEqual(await ana.comprobar(), { error: "Esta cuenta la conectó el equipo de VICINO. Si algo no funciona, escríbenos." });
    assert.deepEqual([ana.meta.peticiones, await canalesDe(ana.tienda)], [[], antes], red);
  }
});

test("cada quien comprueba solo lo suyo: ni otra tienda, ni quien administra, ni alguien sin sesión", async () => {
  const ana = await preparar();
  ana.enVivo.enSuLugar = (peticion) => (DE_LOS_AVISOS(peticion) ? new TypeError("fetch failed") : undefined);
  await ana.conectada();
  ana.enVivo.enSuLugar = undefined;
  const antes = await canalesDe(ana.tienda);
  const pedidas = ana.meta.peticiones.length;
  for (const persona of [await nuevaTienda(db, { nombre: "Beto" }), ADMIN]) {
    const suyo = new Navegador("web");
    suyo.entrar(persona);
    const NADA = { red: "messenger", estado: "no_conectado", cuenta: null, permisos: [] };
    assert.deepEqual(await ana.comprobar(suyo), { conexion: NADA });
    assert.deepEqual(await ana.enPantalla(suyo), NADA);
  }
  assert.deepEqual(await ana.comprobar(new Navegador("web")), { error: "Necesitas iniciar sesión." });
  for (const red of ["tiktok", "", null, undefined, { red: "messenger" }]) {
    assert.deepEqual(await ana.vicino.enMisRedes(ana.navegador, (a) => a.comprobarConexion(red)), { error: "Esa red no se puede comprobar." }, String(red));
  }
  assert.deepEqual([await canalesDe(ana.tienda), ana.meta.peticiones.length], [antes, pedidas]);
});

test("sin algo de lo que hace falta no hay ventana, y la persona lee qué pasa", async () => {
  for (const [variable, red] of [
    ["META_APP_ID"], ["META_LOGIN_CONFIG_MESSENGER"], ["META_LOGIN_CONFIG_INSTAGRAM", "instagram"], ["META_APP_SECRET"], ["REDES_LLAVE_MAESTRA_1"], ["REDES_LLAVE_MAESTRA_ACTIVA"],
  ] as Array<[string, Escena["red"]?]>) {
    const ana = await preparar({ red, servidor: { env: { [variable]: undefined } } });
    const { estado, destino } = await ana.hastaMeta();
    assert.equal(destino, null, variable);
    assert.deepEqual(ana.avisosDeSentry(), [{ action: "viaje-de-redes", paso: "abrir", codigo: "sin_configurar" }], variable);
    // Si alguien regresa de Meta de todos modos, no se pide una llave que no se podria guardar.
    assert.match(textoDe((await ana.volver(estado)).html), /Meta no contestó/, variable);
    assert.deepEqual([ana.meta.peticiones, await llavesDe(ana.tienda)], [[], []], variable);
    ana.sinRastro();
  }
});

test("si lo que falla es la base, se dice y se puede repetir", async () => {
  let cae = "";
  const alLlamar = (que: string) => { if (que === cae) throw Object.assign(new Error("sin base"), { code: "57P01" }); };
  const ana = await preparar({ servidor: { alLlamar } });
  const NO_SE_PUDO = { error: "No pudimos comprobar Messenger. Inténtalo de nuevo en un momento." };
  const comprobante = await ana.hastaListo();
  // La cuenta ya quedo conectada: que no se pueda leer despues no es motivo para decir que no.
  cae = "canales_meta";
  const terminada = await ana.confirmar(comprobante);
  assert.deepEqual(terminada, { conexion: { red: "messenger", estado: "conectando", cuenta: "Panadería Ana", permisos: LOS_DOS } });
  assert.deepEqual(ana.avisosDeSentry(), [{ action: "viaje-de-redes", paso: "comprobar", codigo: "57P01" }]);
  for (const cosa of ["canales_meta", "leer_llave_de_red", "anotar_conexion_de_red"]) {
    cae = cosa;
    assert.deepEqual(await ana.comprobar(), NO_SE_PUDO, cosa);
  }
  cae = "";
  await ana.comprobar();
  assert.equal((await ana.enPantalla()).estado, "conectado");
  ana.sinRastro();
});

test("la llave no sale en ningún lado aunque Meta la repita en un error, en una forma rara o en una excepción", async () => {
  const REPITE: Array<(llave: string) => Response | Error> = [
    (llave) => errorDeMeta(100, { mensaje: `Malformed access token ${llave}` }),
    (llave) => errorDeMeta(190, { mensaje: llave }),
    (llave) => new TypeError(`fetch https://graph.facebook.com/me?access_token=${llave}`),
    (llave) => Response.json({ id: llave, data: [{ id: llave, name: llave }], paging: { next: `https://graph.facebook.com/?access_token=${llave}` } }),
  ];
  const conLaLlave = (ana: Preparada, repite: (llave: string) => Response | Error, cuales: (peticion: PeticionAMeta) => boolean) => {
    ana.enVivo.enSuLugar = (peticion) => (cuales(peticion) ? repite(peticion.bearer ?? ana.meta.llave) : undefined);
  };
  for (const [red, repite] of CON_META.flatMap((una) => REPITE.map((repite) => [una, repite] as const))) {
    for (const cuales of [
      ({ url }: PeticionAMeta) => url.pathname.endsWith("access_token"), ({ url }: PeticionAMeta) => url.pathname === "/v27.0",
      ({ url }: PeticionAMeta) => /assigned_(pages|instagram_accounts)$/.test(url.pathname),
    ]) {
      const ana = await preparar({ red });
      const { estado } = await ana.hastaMeta();
      conLaLlave(ana, repite, cuales);
      assert.doesNotMatch((await ana.volver(estado)).html, /conexion=/);
      ana.sinRastro();
    }
    const beto = await preparar({ red });
    const comprobante = await beto.hastaListo();
    conLaLlave(beto, repite, () => true);
    assert.ok("conexion" in (await beto.confirmar(comprobante)));
    await beto.comprobar();
    beto.sinRastro();
  }
});

test("WhatsApp todavía no se comprueba, y apagada no existe", async () => {
  const ana = await preparar();
  const respuesta = await ana.comprobar(ana.navegador, "whatsapp");
  assert.match("error" in respuesta ? respuesta.error : "", /^Todavía no se puede conectar WhatsApp/);
  const apagada = await preparar({ servidor: { bandera: "" } });
  await assert.rejects(apagada.comprobar(), /NEXT_HTTP_ERROR_FALLBACK;404/);
  assert.deepEqual([ana.vicino.argumentos, apagada.vicino.argumentos], [[], []]);
});
