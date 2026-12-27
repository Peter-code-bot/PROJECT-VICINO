// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261228000000_redes_del_vendedor: la base de «Mis redes», donde quien vende conecta su Instagram, su Messenger o su
// WhatsApp. Que cada paso lo de solo quien debe, que una cuenta sea de una sola tienda, que la llave entre siempre
// cifrada y se tire en cuanto sobra, y que lo que el equipo ya conecto siga igual. Con las que siguieron puestas: lo que
// se prueba son las funciones de hoy.
//
//   pnpm exec tsx scripts/test-redes-del-vendedor-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { aplicar, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, MIGRACION, REVERSION, TEXTOS, avisoDeInstagram, cargarCofre, como, crearBaseDeRedes, entorno, foto, idDeMeta, lasQueSiguen,
  llamar, nuevaLlave, nuevaTienda, pagina, pasosEn, ponerEnLaLista, rechaza, telefono, usuarioDe,
  type Cofre, type Fila, type Papel, type Red, type Viaje,
} from "./lib/pglite-redes";

/** Las funciones nuevas y el unico papel que ejecuta cada una. Desde 20261231001300, a la de habilitar no llega ninguno: la suya recibe quien lo pide. */
const FUNCIONES: Record<string, Papel> = {
  "public.abrir_conexion_de_red(text,text,text)": "service_role",
  "public.anotar_conexion_de_red(uuid,text)": "service_role",
  "public.cancelar_conexion_de_red(text)": "service_role",
  "public.desconectar_mi_red(text,uuid)": "authenticated",
  "public.empezar_conexion_de_red(uuid,text,text,text,text)": "service_role",
  "public.fallar_conexion_de_red(uuid,text)": "service_role",
  "public.guardar_llave_de_red(uuid,uuid,text,text[],jsonb,text,text,text,timestamp with time zone)": "service_role",
  "public.habilitar_redes_de_vendedor(uuid,boolean)": "authenticated",
  "public.leer_llave_de_red(text,uuid,uuid)": "service_role",
  "public.llaves_de_red_por_revisar(integer)": "service_role",
  "public.otra_tienda_usa_la_cuenta_de_whatsapp(text,uuid)": "service_role",
  "public.puedo_conectar_redes()": "authenticated",
  "public.recibir_vuelta_de_red(text,text)": "service_role",
  "public.recifrar_llave_de_red(uuid,text,text)": "service_role",
  "public.terminar_conexion_de_red(uuid,text,text)": "service_role",
  "public.vencer_conexiones_de_red()": "service_role",
  "public.ver_conexion_de_red(text)": "authenticated",
};
const TAREA = "vencer-conexiones-de-red | */10 * * * * | SELECT public.vencer_conexiones_de_red()";
const TABLAS = ["habilitados", "intentos", "llaves"].map((tabla) => `redes_privadas.${tabla}`);

let db: PGlite;
let cofre: Cofre;
let r: ReturnType<typeof pasosEn>;
/** La tienda que el equipo ya tenia conectada antes de la migracion, y la base de ese momento. */
let delEquipo: Awaited<ReturnType<typeof conectarPorElEquipo>>;
let antes: { foto: Awaited<ReturnType<typeof foto>>; canales: Fila[] };
/** Y la de recien puesta la migracion, sin las que siguieron. */
let recienPuesta: Awaited<ReturnType<typeof foto>>;

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
async function sola<T = Fila>(sql: string, valores: unknown[] = []): Promise<T> {
  const todas = await filas<T>(sql, valores);
  assert.equal(todas.length, 1, `una sola fila: ${sql}`);
  return todas[0]!;
}
const intento = (id: string) => sola("select paso, motivo, opciones from redes_privadas.intentos where id = $1", [id]);
const llave = (id: string) => sola("select estado, retirada_por, llave_cifrada from redes_privadas.llaves where id = $1", [id]);
const numero = (id: string) => sola("select * from public.canales_whatsapp where id = $1", [id]);
const cuentaDeMeta = (id: string) => sola("select * from public.canales_meta where id = $1", [id]);
/** Viven en tablas distintas: lo que vale para una se prueba en las dos. */
const POR_TABLA = [
  { red: "messenger", cuenta: pagina, tabla: "public.canales_meta", leerCanal: cuentaDeMeta, pausar: "cambiar_estado_canal_meta" },
  { red: "whatsapp", cuenta: telefono, tabla: "public.canales_whatsapp", leerCanal: numero, pausar: "cambiar_estado_canal_whatsapp" },
] as const;
/** Si al hacer eso cambia desde cuando esta asi el canal. */
async function mueveLaFecha(tabla: string, canal: string, hacer: () => Promise<unknown>): Promise<boolean> {
  await filas(`update ${tabla} set conexion_at = '2026-12-01T12:00:00Z' where id = $1`, [canal]);
  await hacer();
  return (await sola<{ nueva: boolean }>(`select conexion_at > '2026-12-02' as nueva from ${tabla} where id = $1`, [canal])).nueva;
}
const suspender = (tienda: string, si = true) => filas("update public.profiles set is_hidden = $2 where id = $1", [tienda, si]);
const vencido = (viaje: Viaje) => filas("update redes_privadas.intentos set vence_at = now() - interval '1 minute' where id = $1", [viaje.intento]);
const delAdmin = <T>(funcion: string, argumentos: Fila) => llamar<T>(db, "authenticated", ADMIN, funcion, argumentos);

/** Las dos bandejas de una tienda, sin las columnas de esta migracion ni las de las que siguieron. */
const canalesDe = (tienda: string, base = db) => filas(`
  select to_jsonb(w) - array['origen', 'conexion', 'conexion_at', 'conectada_at', 'convive_con_telefono', 'fuera_de_la_nube_desde', 'fuera_de_la_nube_hasta'] as canal
    from public.canales_whatsapp w where negocio_id = $1
  union all
  select to_jsonb(m) - array['origen', 'conexion', 'conexion_at', 'conectada_at'] from public.canales_meta m where negocio_id = $1`, [tienda], base);

async function conectarPorElEquipo(base: PGlite) {
  const tienda = await nuevaTienda(base, { negocio: "Fonda Lupe", piloto: false });
  const [phone, cuenta] = [idDeMeta(), idDeMeta()];
  const canal = await llamar<string>(base, "authenticated", ADMIN, "conectar_canal_whatsapp", {
    p_negocio_id: tienda, p_phone_number_id: phone, p_waba_id: idDeMeta(), p_numero_mostrado: "+52 222 111 1111",
  });
  await llamar(base, "authenticated", ADMIN, "conectar_canal_meta", {
    p_negocio_id: tienda, p_plataforma: "messenger", p_cuenta_id: cuenta, p_pagina_id: cuenta, p_nombre_mostrado: "Fonda Lupe",
  });
  const { rows } = await base.query<{ id: string }>(`insert into public.conversaciones_whatsapp (canal_id, negocio_id, wa_id, ultimo_entrante_at)
    values ($1, $2, '5212220000000', now()) returning id`, [canal, tienda]);
  return { tienda, canal, phone, conversacion: rows[0]!.id };
}

before(async () => {
  db = await crearBaseDeRedes();
  cofre = await cargarCofre();
  r = pasosEn(db, cofre);
  delEquipo = await conectarPorElEquipo(db);
  antes = { foto: await foto(db), canales: await canalesDe(delEquipo.tienda) };
  await aplicar(db, MIGRACION);
  recienPuesta = await foto(db);
  for (const siguiente of lasQueSiguen(MIGRACION)) await aplicar(db, siguiente);
});
after(() => db?.close());

// --- Lo que ya habia ---

test("lo que el equipo ya conecto sigue igual, y queda dicho que es del equipo", async () => {
  const { tienda, canal, phone, conversacion } = delEquipo;
  assert.equal(antes.canales.length, 2);
  assert.deepEqual(await canalesDe(tienda), antes.canales);
  const NUEVO = { origen: "equipo", conexion: "bien", conexion_at: null };
  assert.deepEqual(await filas("select origen, conexion, conexion_at from public.canales_meta where negocio_id = $1", [tienda]), [NUEVO]);
  assert.deepEqual(
    await filas("select origen, conexion, conexion_at, convive_con_telefono from public.canales_whatsapp where negocio_id = $1", [tienda]),
    [{ ...NUEVO, convive_con_telefono: false }]);

  const contestar = () => r.persona<Fila>(tienda, "preparar_envio_whatsapp", { p_conversacion_id: conversacion, p_texto: "Hola" });
  assert.equal((await contestar()).phone_number_id, phone);
  await delAdmin("cambiar_estado_canal_whatsapp", { p_canal_id: canal, p_activo: false });
  await rechaza(contestar(), "55000", /pausado/);
  await delAdmin("cambiar_estado_canal_whatsapp", { p_canal_id: canal, p_activo: true });
  const paginaDelEquipo = (await sola("select id from public.canales_meta where negocio_id = $1", [tienda])).id as string;
  assert.equal(await r.desconectar(tienda, "whatsapp", canal), false, "lo que conecto el equipo lo quita el equipo");
  assert.equal(await r.desconectar(tienda, "messenger", paginaDelEquipo), false);
  assert.deepEqual([(await numero(canal)).conexion, (await cuentaDeMeta(paginaDelEquipo)).conexion], ["bien", "bien"]);
  assert.equal((await contestar()).phone_number_id, phone);
});

test("el equipo puede quitar un canal como hoy; el que conecto la tienda, si ya lo solto, y su llave se va con el", async () => {
  const [equipo, tienda] = [await conectarPorElEquipo(db), await nuevaTienda(db)];
  const { llave: guardada, canal } = await r.conectar(tienda, "whatsapp", telefono());
  // Mientras lo tiene ella no se lo quita nadie: desde 20261231001100 tambien lo dice la base.
  await rechaza(delAdmin("eliminar_canal_whatsapp", { p_canal_id: canal }), "22023", /solo ella lo desconecta/);
  assert.equal(await r.desconectar(tienda, "whatsapp", canal), true);
  for (const id of [equipo.canal, canal]) {
    await delAdmin("eliminar_canal_whatsapp", { p_canal_id: id });
    assert.deepEqual(await filas("select 1 from public.canales_whatsapp where id = $1", [id]), []);
  }
  assert.deepEqual(await filas("select 1 from redes_privadas.llaves where id = $1", [guardada.id]), []);
  assert.ok(await r.conectar(tienda, "whatsapp", telefono()), "y ya puede conectar otro numero");
});

test("ninguna funcion que ya habia cambia, y las nuevas son estas, cada una para un solo papel", async () => {
  const deAntes = new Set(antes.foto.funciones.map(({ firma }) => firma));
  assert.deepEqual(recienPuesta.funciones.filter(({ firma }) => deAntes.has(firma)), antes.foto.funciones);
  assert.deepEqual(recienPuesta.permisos, antes.foto.permisos, "ni un permiso, una politica o un disparador de los que habia");

  const nuevas = recienPuesta.funciones.filter(({ firma }) => !deAntes.has(firma));
  assert.deepEqual(
    Object.fromEntries(nuevas.map(({ firma, permisos }) => [firma, permisos])),
    Object.fromEntries(Object.entries(FUNCIONES).map(([firma, papel]) => [firma, [`${papel}:EXECUTE`, "postgres:EXECUTE"].sort().join(" ")])));
  assert.deepEqual(nuevas.filter(({ forma }) => !forma.includes('search_path=""')), []);
  assert.deepEqual(await filas(`select p.oid::regprocedure::text as abierta from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.pronamespace = 'redes_privadas'::regnamespace and a.grantee <> p.proowner`), []);
});

// --- Quien puede ---

test("a las tablas privadas no llega nadie, ni la llave de servidor", async () => {
  const tienda = await nuevaTienda(db);
  for (const [papel, persona] of [["anon", null], ["authenticated", tienda], ["authenticated", ADMIN], ["service_role", null]] as const) {
    for (const tabla of TABLAS) {
      for (const sql of [`select * from ${tabla}`, `insert into ${tabla} default values`, `update ${tabla} set negocio_id = null`, `delete from ${tabla}`]) {
        await rechaza(como(db, papel, persona, sql), "42501");
      }
      assert.deepEqual(await sola("select has_table_privilege($1, $2, 'select, insert, update, delete, truncate') as alcanza", [papel, tabla]), { alcanza: false });
    }
  }
  assert.deepEqual(await filas("select relname from pg_class where relnamespace = 'redes_privadas'::regnamespace and relkind = 'r' and not relrowsecurity"), []);
});

test("cada funcion le dice que no a los demas papeles", async () => {
  const tienda = await nuevaTienda(db);
  const sesiones: Array<[Papel, string | null]> = [["anon", null], ["authenticated", tienda], ["authenticated", ADMIN], ["service_role", null]];
  for (const [firma, papel] of Object.entries(FUNCIONES)) {
    const [, nombre, tipos] = /^(.*)\((.*)\)$/.exec(firma)!;
    const nulos = tipos!.split(",").filter(Boolean).map((tipo) => `null::${tipo}`).join(", ");
    for (const [otro, persona] of sesiones.filter(([cual]) => cual !== papel)) {
      await rechaza(como(db, otro, persona, `select ${nombre}(${nulos})`), "42501", /^permission denied for function/);
    }
  }
});

test("al piloto mete y saca solo el equipo, y queda en la bitacora", async () => {
  const tienda = await nuevaTienda(db, { piloto: false });
  const puede = () => r.persona<boolean>(tienda, "puedo_conectar_redes");
  const pilotear = (quien: string, p_negocio_id: string | null, p_habilitado: boolean | null) =>
    r.servidor("habilitar_redes_de_vendedor", { p_actor_id: quien, p_negocio_id, p_habilitado });
  assert.equal(await puede(), false);
  await rechaza(r.empezar(tienda, "messenger"), "42501", TEXTOS.noDisponible);
  await rechaza(pilotear(tienda, tienda, true), "42501", "Solo un administrador puede habilitar esto.");
  assert.equal(await puede(), false);

  await pilotear(ADMIN, tienda, true);
  assert.equal(await puede(), true);
  assert.ok(await r.empezar(tienda, "messenger"));
  await filas("update public.profiles set es_vendedor = false where id = $1", [tienda]);
  assert.equal(await puede(), false, "quien deja de vender, tampoco");
  await rechaza(r.empezar(tienda, "messenger"), "42501", TEXTOS.noDisponible);
  await rechaza(pilotear(ADMIN, tienda, true), "22023");
  await pilotear(ADMIN, tienda, false);
  await filas("update public.profiles set es_vendedor = true where id = $1", [tienda]);
  assert.equal(await puede(), false, "sacarla vale aunque ya no vendiera");

  for (const [quien, valor] of [[tienda, null], [null, true], [randomUUID(), true], [randomUUID(), false]] as const) {
    await rechaza(pilotear(ADMIN, quien, valor), "22023");
  }
  assert.deepEqual(
    await filas("select actor_id, action, target_type, metadata from public.audit_log where target_id = $1 order by created_at", [tienda]),
    [true, false].map((habilitado) => ({ actor_id: ADMIN, action: "redes.habilitar", target_type: "profile", metadata: { habilitado } })));
});

test("suspendida o fuera del piloto no empieza ni termina, aunque ya fuera a la mitad", async () => {
  const cuenta = pagina();
  const tienda = await nuevaTienda(db);
  const { viaje } = await r.hastaConfirmar(tienda, "messenger", [cuenta]);
  await suspender(tienda);
  await rechaza(r.empezar(tienda, "messenger"), "55000", TEXTOS.suspendida);
  await rechaza(r.terminar(viaje, cuenta.cuenta_id), "55000", TEXTOS.suspendida);
  await suspender(tienda, false);
  await ponerEnLaLista(db, tienda, false);
  await rechaza(r.terminar(viaje, cuenta.cuenta_id), "42501", TEXTOS.noDisponible);
  await rechaza(r.empezar(null as unknown as string, "messenger"), "42501", TEXTOS.noDisponible);
  assert.deepEqual(await canalesDe(tienda), []);
});

test("diez viajes por hora y por tienda", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  for (let i = 0; i < 10; i++) await r.empezar(tienda, "messenger");
  await rechaza(r.empezar(tienda, "instagram"), "55000", TEXTOS.muchosIntentos);
  assert.ok(await r.empezar(otra, "messenger"));
  await filas("update redes_privadas.intentos set created_at = now() - interval '61 minutes' where negocio_id = $1", [tienda]);
  assert.ok(await r.empezar(tienda, "instagram"));
});

// --- El viaje ---

test("un viaje de la web no nace sin la huella del navegador que lo empezo; uno de la app no la lleva", async () => {
  const tienda = await nuevaTienda(db);
  const huella = () => cofre.huellaDePase(cofre.generarPase());
  const crear = (cambios: Fila) => r.servidor("empezar_conexion_de_red", {
    p_negocio_id: tienda, p_red: "messenger", p_superficie: "web", p_estado_hash: huella(), p_inicio_hash: huella(), ...cambios,
  });
  for (const mal of [
    { p_inicio_hash: null }, { p_superficie: "app" }, { p_inicio_hash: "sin-forma" }, { p_estado_hash: "sin-forma" },
    { p_red: "tiktok" }, { p_superficie: "correo" },
  ]) await rechaza(crear(mal), "23514");
  assert.deepEqual(await filas("select 1 from redes_privadas.intentos where negocio_id = $1", [tienda]), []);
  assert.ok(await crear({}));
  assert.ok(await crear({ p_superficie: "app", p_inicio_hash: null }));
});

test("en la web el boleto lo abre una vez, y solo, el navegador que empezo; dice a que tienda va y desde cuando esta", async () => {
  const tienda = await nuevaTienda(db, { nombre: "Guadalupe", negocio: "Fonda Lupe", desde: "2026-05-04T18:30:00Z" });
  const viaje = await r.empezar(tienda, "messenger");
  assert.equal(await r.abrir({ ...viaje, inicio: null }), null, "sin la huella");
  assert.equal(await r.abrir({ ...viaje, inicio: cofre.generarPase() }), null, "con la de otro navegador");
  assert.equal(await r.abrir({ ...viaje, boleto: cofre.generarPase() }), null, "con un boleto inventado");
  assert.equal(await r.servidor("abrir_conexion_de_red", {
    p_estado_hash: cofre.huellaDePase(viaje.boleto), p_navegador_hash: null, p_inicio_hash: cofre.huellaDePase(viaje.inicio!),
  }), null, "sin decir que navegador");

  const { desde, segundos, ...abierto } = (await r.abrir(viaje))!;
  assert.deepEqual(abierto, { red: "messenger", tienda: "Fonda Lupe", usuario: usuarioDe(tienda) }, "nada de eso lo gasto");
  assert.ok(Number(segundos) > 840 && Number(segundos) <= 900, `lo que le queda: ${segundos}`);
  assert.equal(new Date(desde as string).toISOString(), "2026-05-04T18:30:00.000Z");
  assert.equal(await r.abrir({ ...viaje, navegador: cofre.generarPase() }), null, "ya abierto, no se abre en otro");
});

test("en la app el boleto se abre sin esa huella, y a donde volver lo dice la base", async () => {
  const viaje = await r.empezar(await nuevaTienda(db, { nombre: "Beto" }), "instagram", "app");
  assert.equal((await r.abrir({ ...viaje, inicio: cofre.generarPase() }))?.tienda, "Beto", "si llega una huella, no estorba");
  assert.equal((await r.volver(viaje))?.superficie, "app");
});

test("la vuelta pide el boleto y el navegador juntos, y vale una vez", async () => {
  const tienda = await nuevaTienda(db, { nombre: "Ana" });
  const viaje = await r.empezar(tienda, "messenger");
  assert.equal(await r.volver(viaje), null, "sin haberlo abierto");
  const { desde } = (await r.abrir(viaje))!;
  assert.equal(await r.volver({ ...viaje, navegador: cofre.generarPase() }), null, "con otro navegador");
  assert.equal(await r.volver({ ...viaje, boleto: cofre.generarPase() }), null, "con otro boleto");
  assert.deepEqual(await r.volver(viaje), {
    intento_id: viaje.intento, negocio_id: tienda, red: "messenger", superficie: "web", tienda: "Ana", usuario: usuarioDe(tienda), desde,
  }, "nada de eso lo gasto");
  assert.equal(await r.volver(viaje), null, "la misma vuelta otra vez");
  await rechaza(r.abrir({ ...(await r.empezar(tienda, "messenger")), navegador: viaje.navegador }), "23505");
});

test("a los 15 minutos el boleto ya no abre ni regresa", async () => {
  const tienda = await nuevaTienda(db);
  const [sinAbrir, abierto] = [await r.empezar(tienda, "messenger"), await r.empezar(tienda, "messenger")];
  assert.ok(await r.abrir(abierto));
  assert.deepEqual(
    await sola("select extract(epoch from vence_at - created_at)::int as segundos from redes_privadas.intentos where id = $1", [abierto.intento]),
    { segundos: 900 });
  for (const viaje of [sinAbrir, abierto]) await vencido(viaje);
  assert.equal(await r.abrir(sinAbrir), null);
  assert.equal(await r.volver(abierto), null);

  const justo = await r.deVuelta(tienda, "messenger");
  await vencido(justo);
  await r.guardar(justo, [pagina()]);
  const { vence_at } = (await r.ver(tienda, justo.comprobante))!;
  assert.ok(new Date(vence_at as string).getTime() - Date.now() > 14 * 60_000, "para elegir cuenta hay otros 15");
});

test("si en la ventana de Meta algo falla queda el motivo, y ese viaje ya no sigue; al que ya trajo su llave no le hace nada", async () => {
  const tienda = await nuevaTienda(db);
  const fallar = (viaje: Viaje) => r.servidor("fallar_conexion_de_red", { p_intento_id: viaje.intento, p_motivo: "sin_cuentas" });
  const [sinAbrir, deVuelta] = [await r.empezar(tienda, "instagram"), await r.deVuelta(tienda, "instagram")];
  for (const viaje of [sinAbrir, deVuelta]) {
    await fallar(viaje);
    assert.deepEqual(await intento(viaje.intento), { paso: "fallido", motivo: "sin_cuentas", opciones: [] });
  }
  assert.equal(await r.abrir(sinAbrir), null);
  await rechaza(r.guardar(deVuelta, [pagina()]), "55000", TEXTOS.noEsperaLlave);
  assert.deepEqual(await filas("select 1 from redes_privadas.llaves where negocio_id = $1", [tienda]), []);

  const cuenta = pagina();
  const { viaje } = await r.hastaConfirmar(tienda, "messenger", [cuenta]);
  await fallar(viaje);
  assert.ok(await r.terminar(viaje, cuenta.cuenta_id));
  await fallar(viaje);
  assert.equal((await intento(viaje.intento)).paso, "terminado");
});

test("quien empezo ve lo que compartio y elige una; otra tienda, con el comprobante, no ve ni termina", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  const [una, dos] = [pagina(), { ...pagina(), nombre: "Panadería ".repeat(14) }];
  const { viaje } = await r.hastaConfirmar(tienda, "messenger", [una, dos]);
  const { vence_at, ...visto } = (await r.ver(tienda, viaje.comprobante))!;
  assert.ok(new Date(vence_at as string).getTime() > Date.now());
  assert.deepEqual(visto, { red: "messenger", opciones: [una, dos].map(({ cuenta_id, nombre }) => ({ cuenta_id, nombre })) });
  assert.equal(await r.ver(otra, viaje.comprobante), null);
  assert.equal(await r.ver(tienda, cofre.generarPase()), null);

  await rechaza(r.terminar({ ...viaje, tienda: otra }, una.cuenta_id), "P0002", TEXTOS.noLaEncontramos);
  await rechaza(r.terminar({ ...viaje, comprobante: cofre.generarPase() }, una.cuenta_id), "P0002", TEXTOS.noLaEncontramos);
  await rechaza(r.terminar(viaje, idDeMeta()), "22023", TEXTOS.noLaCompartiste);
  const canal = await r.terminar(viaje, dos.cuenta_id);
  assert.deepEqual(await sola(`select cuenta_id, negocio_id, origen, conexion, conectado_por, nombre_mostrado, conexion_at is not null as con_fecha
    from public.canales_meta where id = $1`, [canal]), {
    cuenta_id: dos.cuenta_id, negocio_id: tienda, origen: "vendedor", conexion: "conectando", conectado_por: tienda,
    nombre_mostrado: dos.nombre.slice(0, 100), con_fecha: true,
  });
  assert.deepEqual(await intento(viaje.intento), { paso: "terminado", motivo: null, opciones: [] });
  await rechaza(r.terminar(viaje, una.cuenta_id), "55000", TEXTOS.yaNoVale);
  assert.equal(await r.ver(tienda, viaje.comprobante), null);

  const { viaje: sinLlave, llave: perdida } = await r.hastaConfirmar(otra, "messenger", [una]);
  await filas("delete from redes_privadas.llaves where id = $1", [perdida.id]);
  await rechaza(r.terminar(sinLlave, una.cuenta_id), "55000", "Esta conexión se venció. Empieza de nuevo.");
  assert.deepEqual(await canalesDe(otra), [], "sin su llave no queda una cuenta a medias");
});

// --- La llave ---

test("una llave sin cifrar no entra, y el error no la repite", async () => {
  const tienda = await nuevaTienda(db);
  const viaje = await r.deVuelta(tienda, "messenger");
  const enClaro = nuevaLlave();
  const sinRepetirla = async (intentar: Promise<unknown>, codigo: string) => {
    const { message, detail, hint, where } = await rechaza(intentar, codigo);
    assert.ok(![message, detail, hint, where].join(" ").includes(enClaro.slice(0, 20)), "el error lleva la llave");
  };
  const guardarla = (cambios: Fila) => r.servidor("guardar_llave_de_red", {
    p_intento_id: viaje.intento, p_llave_id: randomUUID(), p_llave_cifrada: enClaro, p_permisos: [],
    p_opciones: JSON.stringify([pagina()]), p_comprobante_hash: cofre.huellaDePase(viaje.comprobante), ...cambios,
  });
  await sinRepetirla(guardarla({}), "23514");
  await sinRepetirla(guardarla({ p_llave_id: null }), "23502");
  for (const p_opciones of ["[]", "{}", null, JSON.stringify(Array.from({ length: 101 }, () => pagina()))]) await rechaza(guardarla({ p_opciones }), "22023");
  await rechaza(guardarla({ p_comprobante_hash: null }), "22023");
  assert.equal((await intento(viaje.intento)).paso, "de_vuelta", "y el viaje sigue esperando la buena");
  assert.deepEqual(await filas("select 1 from redes_privadas.llaves where negocio_id = $1", [tienda]), []);

  // La tabla misma la rechaza, venga de donde venga.
  await rechaza(filas("insert into redes_privadas.llaves (id, negocio_id, red, llave_cifrada) values ($1, $2, 'messenger', $3)",
    [randomUUID(), tienda, enClaro]), "23514");
  const { cifrada, id } = await r.guardar(viaje, [pagina()]);
  assert.deepEqual(await sola("select permisos, negocio_meta_id, configuracion_id, vence_at from redes_privadas.llaves where id = $1", [id]),
    { permisos: ["mensajes"], negocio_meta_id: null, configuracion_id: null, vence_at: null });
  await rechaza(filas("update redes_privadas.llaves set llave_cifrada = $2 where id = $1", [id, enClaro]), "23514");
  await rechaza(filas("update redes_privadas.llaves set estado = 'activa' where id = $1", [id]), "23514");
  await rechaza(filas("update redes_privadas.llaves set estado = 'retirada' where id = $1", [id]), "23514");
  assert.deepEqual(await llave(id), { estado: "pendiente", retirada_por: null, llave_cifrada: cifrada });
});

test("el servidor recupera la llave que guardo, y solo en su tienda y en su red", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  const cuenta = pagina();
  const viaje = await r.deVuelta(tienda, "messenger");
  const DE_META = { p_negocio_meta_id: "1000000001", p_configuracion_id: "2000000002", p_vence_at: "2027-03-01T06:00:00Z" };
  const guardada = await r.guardar(viaje, [cuenta], undefined, DE_META);
  const canal = await r.terminar(viaje, cuenta.cuenta_id);
  assert.deepEqual(await sola("select negocio_meta_id, configuracion_id from redes_privadas.llaves where id = $1", [guardada.id]),
    { negocio_meta_id: "1000000001", configuracion_id: "2000000002" });
  const { llave_id, llave_cifrada, vence_at } = (await r.leer("messenger", canal, tienda))!;
  assert.deepEqual([llave_id, llave_cifrada, new Date(vence_at!).toISOString()], [guardada.id, guardada.cifrada, "2027-03-01T06:00:00.000Z"]);
  const lugar = { fila: llave_id, tienda, red: "messenger" as Red };
  assert.equal(cofre.abrirLlave(llave_cifrada, lugar, entorno(1)).revelar(), guardada.valor);
  for (const otro of [{ tienda: otra }, { red: "instagram" as Red }, { fila: randomUUID() }]) {
    assert.throws(() => cofre.abrirLlave(llave_cifrada, { ...lugar, ...otro }, entorno(1)), /no abre/);
  }
  assert.equal(await r.leer("messenger", canal, otra), null);
  assert.equal(await r.leer("instagram", canal, tienda), null);
  assert.deepEqual(await como(db, "authenticated", otra, "select id from public.canales_meta"), [], "otra tienda ni ve la cuenta");
});

test("al cambiar de clave maestra se vuelve a cifrar, si nadie la cambio mientras tanto", async () => {
  const tienda = await nuevaTienda(db);
  const { llave: guardada, canal } = await r.conectar(tienda, "messenger", pagina());
  const lugar = { fila: guardada.id, tienda, red: "messenger" as Red };
  const nueva = cofre.recifrarLlave(guardada.cifrada, lugar, entorno(2));
  const recifrar = (p_anterior: string, p_nueva: string) =>
    r.servidor<boolean>("recifrar_llave_de_red", { p_llave_id: guardada.id, p_anterior, p_nueva });
  assert.equal(await recifrar(nueva, nueva), false, "ya no era esa");
  const { message, detail } = await rechaza(recifrar(guardada.cifrada, guardada.valor), "23514");
  assert.ok(!`${message} ${detail}`.includes(guardada.valor.slice(0, 20)), "el error lleva la llave");
  assert.equal(await recifrar(guardada.cifrada, nueva), true);
  const { llave_cifrada } = (await r.leer("messenger", canal, tienda))!;
  assert.match(llave_cifrada, /^v1\.2\./);
  assert.equal(cofre.abrirLlave(llave_cifrada, lugar, entorno(2)).revelar(), guardada.valor);
});

// --- Cancelar ---

test("se cancela en cualquier paso desde el navegador que hizo el viaje: se cierra y la llave se tira ahi mismo", async () => {
  const tienda = await nuevaTienda(db);
  const cuenta = pagina();
  const abierto = await r.empezar(tienda, "messenger");
  await r.abrir(abierto);
  const deVuelta = await r.deVuelta(tienda, "messenger");
  const { viaje: porConfirmar, llave: guardada } = await r.hastaConfirmar(tienda, "messenger", [cuenta], "app");

  assert.equal(await r.cancelar(cofre.generarPase()), false, "otro navegador no cancela nada");
  assert.equal((await llave(guardada.id)).estado, "pendiente");
  for (const viaje of [abierto, deVuelta, porConfirmar]) {
    assert.equal(await r.cancelar(viaje.navegador), true);
    assert.deepEqual(await intento(viaje.intento), { paso: "fallido", motivo: "cancelada", opciones: [] });
    assert.equal(await r.cancelar(viaje.navegador), true, "cancelar dos veces no falla");
  }
  assert.deepEqual(await llave(guardada.id), { estado: "retirada", retirada_por: "cancelada", llave_cifrada: null });
  assert.equal(await r.volver(abierto), null);
  await rechaza(r.guardar(deVuelta, [cuenta]), "55000", TEXTOS.noEsperaLlave);
  assert.equal(await r.ver(tienda, porConfirmar.comprobante), null);
  await rechaza(r.terminar(porConfirmar, cuenta.cuenta_id), "55000", TEXTOS.yaNoVale);
  assert.deepEqual(await canalesDe(tienda), []);
});

test("lo que ya se conecto no se cancela, y lo que ya vencio conserva su motivo", async () => {
  const tienda = await nuevaTienda(db);
  const { viaje, canal } = await r.conectar(tienda, "messenger", pagina());
  assert.equal(await r.cancelar(viaje.navegador), false);
  assert.equal((await intento(viaje.intento)).paso, "terminado");
  assert.ok(await r.leer("messenger", canal, tienda));
  assert.equal(await r.servidor("cancelar_conexion_de_red", { p_navegador_hash: null }), false);

  const { viaje: tarde } = await r.hastaConfirmar(tienda, "instagram", [pagina()]);
  await vencido(tarde);
  await r.vencer();
  assert.equal(await r.cancelar(tarde.navegador), true);
  assert.equal((await intento(tarde.intento)).motivo, "vencida");
});

// --- Una cuenta, una tienda ---

test("una cuenta es de una sola tienda, y no se dice de cual", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  const [suya, suNumero] = [pagina(), telefono()];
  const { canal } = await r.conectar(tienda, "messenger", suya);
  await r.conectar(tienda, "whatsapp", suNumero);
  const suInstagram = { cuenta_id: idDeMeta(), nombre: "@ana" };
  await r.conectar(tienda, "instagram", suInstagram);
  for (const [red, cuenta] of [
    ["messenger", suya], ["whatsapp", suNumero], ["instagram", suInstagram], ["instagram", { ...suInstagram, pagina_id: idDeMeta() }],
    ["instagram", { cuenta_id: idDeMeta(), pagina_id: suya.pagina_id }],
  ] as const) {
    const { viaje, llave: guardada } = await r.hastaConfirmar(otra, red, [cuenta]);
    await rechaza(r.terminar(viaje, cuenta.cuenta_id), "23505", TEXTOS.deOtraTienda);
    assert.equal((await llave(guardada.id)).estado, "pendiente");
  }
  assert.deepEqual(await canalesDe(otra), []);
  assert.equal((await cuentaDeMeta(canal)).negocio_id, tienda);
  const { canal: porSuPagina } = await r.conectar(tienda, "instagram", { ...suInstagram, pagina_id: suya.pagina_id });
  assert.equal((await cuentaDeMeta(porSuPagina)).pagina_id, suya.pagina_id, "la suya si puede contestar por su propia pagina");
});

test("una tienda tiene una cuenta por red, tambien si conecta dos numeros a la vez", async () => {
  const tienda = await nuevaTienda(db);
  await r.conectar(tienda, "messenger", pagina());
  const { canal } = await r.conectar(tienda, "whatsapp", telefono());
  for (const [red, cuenta, texto] of [["messenger", pagina(), TEXTOS.yaTienesCuenta], ["whatsapp", telefono(), TEXTOS.yaTienesNumero]] as const) {
    const { viaje } = await r.hastaConfirmar(tienda, red, [cuenta]);
    await rechaza(r.terminar(viaje, cuenta.cuenta_id), "23505", texto);
  }
  const { negocio_id, numero_mostrado } = await numero(canal);
  assert.deepEqual([negocio_id, numero_mostrado], [tienda, "+52 222 000 0000"]);

  // Aqui hay una sola conexion: la otra sesion la imita un disparador que mete su numero justo antes que este.
  const [aLaVez, cuenta] = [await nuevaTienda(db), telefono()];
  const { viaje } = await r.hastaConfirmar(aLaVez, "whatsapp", [cuenta]);
  await db.exec(`create function public.se_adelanta() returns trigger language plpgsql as $$ begin
      insert into public.canales_whatsapp (negocio_id, phone_number_id, waba_id) values (new.negocio_id, '${idDeMeta()}', '${idDeMeta()}');
      return new; end $$;
    create trigger se_adelanta before insert on public.canales_whatsapp for each row when (pg_trigger_depth() = 0) execute function public.se_adelanta();`);
  try {
    const { detail } = await rechaza(r.terminar(viaje, cuenta.cuenta_id), "23505", TEXTOS.yaTienesNumero);
    assert.equal(detail ?? "", "");
  } finally {
    await db.exec("drop trigger se_adelanta on public.canales_whatsapp; drop function public.se_adelanta();");
  }
  assert.ok(await r.terminar(viaje, cuenta.cuenta_id), "y el viaje sigue valiendo");
});

test("antes de apagar los avisos de una cuenta de WhatsApp se sabe si otra tienda la usa", async () => {
  const waba = idDeMeta();
  const usaOtra = (p_negocio_id: string | null, p_waba_id: string | null = waba) =>
    r.servidor<boolean>("otra_tienda_usa_la_cuenta_de_whatsapp", { p_waba_id, p_negocio_id });
  const [una, dos] = [await nuevaTienda(db), await nuevaTienda(db)];
  const { canal } = await r.conectar(una, "whatsapp", telefono(waba));
  assert.equal(await usaOtra(una), false, "la suya no cuenta");
  const { canal: otroCanal } = await r.conectar(dos, "whatsapp", telefono(waba));
  assert.equal(await usaOtra(una), true);
  assert.equal(await r.desconectar(una, "whatsapp", canal), true);
  assert.equal(await usaOtra(una), true, "despues de desconectar la suya, la otra sigue");
  assert.equal(await usaOtra(dos), false, "una desconectada ya no la usa");
  assert.equal(await r.desconectar(dos, "whatsapp", otroCanal), true);
  assert.equal(await usaOtra(una), false);

  const tercera = await nuevaTienda(db, { piloto: false });
  await delAdmin("conectar_canal_whatsapp", { p_negocio_id: tercera, p_phone_number_id: idDeMeta(), p_waba_id: waba });
  assert.equal(await usaOtra(una), true, "los que conecto el equipo tambien cuentan");
  await rechaza(usaOtra(null), "22023");
  await rechaza(usaOtra(una, null), "22023");
});

// --- Ya conectada ---

test("lo que conecto el equipo pasa a la llave de la tienda sin perder conversaciones, nombre ni la pausa", async () => {
  const tienda = await nuevaTienda(db);
  const [cuenta, suPagina] = [telefono(), pagina()];
  const canal = await delAdmin<string>("conectar_canal_whatsapp", {
    p_negocio_id: tienda, p_phone_number_id: cuenta.cuenta_id, p_waba_id: idDeMeta(), p_numero_mostrado: "+52 222 111 1111",
  });
  const canalDeMeta = await delAdmin<string>("conectar_canal_meta", {
    p_negocio_id: tienda, p_plataforma: "messenger", p_cuenta_id: suPagina.cuenta_id, p_pagina_id: suPagina.pagina_id, p_nombre_mostrado: "Fonda Lupe",
  });
  await filas("insert into public.conversaciones_whatsapp (canal_id, negocio_id, wa_id) values ($1, $2, '5212220000001')", [canal, tienda]);
  await delAdmin("cambiar_estado_canal_whatsapp", { p_canal_id: canal, p_activo: false });
  await delAdmin("cambiar_estado_canal_meta", { p_canal_id: canalDeMeta, p_activo: false });

  assert.equal((await r.conectar(tienda, "whatsapp", { ...cuenta, nombre: "Panadería Ana", convive: true })).canal, canal);
  assert.equal((await r.conectar(tienda, "messenger", { ...suPagina, nombre: " " })).canal, canalDeMeta);
  const DE_LA_TIENDA = { origen: "vendedor", conexion: "conectando", conectado_por: tienda, estado: "pausado" };
  assert.deepEqual(await sola(`select origen, conexion, conectado_por, estado, numero_mostrado, waba_id, convive_con_telefono as convive
    from public.canales_whatsapp where id = $1`, [canal]), { ...DE_LA_TIENDA, numero_mostrado: "+52 222 111 1111", waba_id: cuenta.waba_id, convive: true });
  assert.deepEqual(await sola("select origen, conexion, conectado_por, estado, nombre_mostrado from public.canales_meta where id = $1", [canalDeMeta]),
    { ...DE_LA_TIENDA, nombre_mostrado: "Fonda Lupe" });
  assert.equal((await filas("select 1 from public.conversaciones_whatsapp where canal_id = $1", [canal])).length, 1);
});

test("la revision anota solo cuatro estados, y si Meta rechazo la llave la tira", async () => {
  const tienda = await nuevaTienda(db);
  assert.equal(await r.anotar(randomUUID(), "bien"), false);
  for (const { red, cuenta, tabla, leerCanal } of POR_TABLA) {
    const { llave: guardada, canal } = await r.conectar(tienda, red, cuenta());
    for (const mal of ["desconectada", "conectando", "", "otra", null]) await rechaza(r.anotar(guardada.id, mal), "22023");
    assert.equal((await leerCanal(canal)).conexion, "conectando");
    for (const conexion of ["bien", "falta_permiso", "mensajes_apagados", "bien"]) {
      assert.equal(await r.anotar(guardada.id, conexion), true);
      assert.equal((await leerCanal(canal)).conexion, conexion);
      assert.equal((await llave(guardada.id)).estado, "activa");
    }
    assert.equal(await mueveLaFecha(tabla, canal, () => r.anotar(guardada.id, "bien")), false, "sigue igual");
    assert.equal(await mueveLaFecha(tabla, canal, () => r.anotar(guardada.id, "falta_permiso")), true);

    assert.equal(await r.anotar(guardada.id, "reconectar"), true);
    assert.deepEqual(await llave(guardada.id), { estado: "retirada", retirada_por: "revocada", llave_cifrada: null });
    assert.equal((await leerCanal(canal)).conexion, "reconectar");
    assert.equal(await r.leer(red, canal, tienda), null);
    assert.equal(await r.anotar(guardada.id, "bien"), false, "lo que diga una llave tirada ya no cuenta");
    assert.equal((await leerCanal(canal)).conexion, "reconectar");
  }
});

test("reconectar conserva el canal, cambia la llave y no quita la pausa del equipo", async () => {
  const tienda = await nuevaTienda(db);
  for (const { red, cuenta: nueva, tabla, pausar, leerCanal } of POR_TABLA) {
    const cuenta = nueva();
    const primera = await r.conectar(tienda, red, cuenta);
    await delAdmin(pausar, { p_canal_id: primera.canal, p_activo: false });
    const segunda = await r.conectar(tienda, red, cuenta);
    assert.equal(segunda.canal, primera.canal);
    assert.deepEqual(await llave(primera.llave.id), { estado: "retirada", retirada_por: "reemplazada", llave_cifrada: null });
    assert.equal(await r.anotar(primera.llave.id, "reconectar"), false, "el rechazo tardio de la vieja no toca a la nueva");
    assert.equal((await r.leer(red, primera.canal, tienda))?.llave_id, segunda.llave.id);
    const { estado, conexion } = await leerCanal(primera.canal);
    assert.deepEqual({ estado, conexion }, { estado: "pausado", conexion: "conectando" });
    assert.equal(await mueveLaFecha(tabla, primera.canal, () => r.conectar(tienda, red, cuenta)), true);
  }
});

test("desconecta solo la tienda, solo lo que ella conecto, y tambien suspendida", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  for (const { red, cuenta, tabla, leerCanal } of POR_TABLA) {
    await suspender(tienda, false);
    const { llave: guardada, canal } = await r.conectar(tienda, red, cuenta());
    for (const quien of [otra, ADMIN]) assert.equal(await r.desconectar(quien, red, canal), false);
    for (const noEs of (["instagram", "messenger", "whatsapp"] as const).filter((cual) => cual !== red)) {
      assert.equal(await r.desconectar(tienda, noEs, canal), false, "no es de esa red");
    }
    assert.equal((await llave(guardada.id)).estado, "activa");

    await suspender(tienda);
    assert.equal(await mueveLaFecha(tabla, canal, async () => assert.equal(await r.desconectar(tienda, red, canal), true)), true);
    assert.deepEqual(await llave(guardada.id), { estado: "retirada", retirada_por: "desconectada", llave_cifrada: null });
    assert.equal(await r.leer(red, canal, tienda), null);
    assert.equal(await r.anotar(guardada.id, "bien"), false, "una revision que llega tarde no la revive");
    assert.equal((await leerCanal(canal)).conexion, "desconectada");
    assert.equal(await r.desconectar(tienda, red, canal), true, "repetirlo no falla");
  }
});

test("quien desconecta puede volver a conectar la misma cuenta, con sus conversaciones", async () => {
  const [tienda, cuenta] = [await nuevaTienda(db), pagina()];
  const { canal } = await r.conectar(tienda, "messenger", cuenta);
  await filas("insert into public.conversaciones_meta (canal_id, negocio_id, plataforma, contacto_id) values ($1, $2, 'messenger', '900000000000002')", [canal, tienda]);
  await r.desconectar(tienda, "messenger", canal);
  const otraVez = await r.conectar(tienda, "messenger", cuenta);
  assert.equal(otraVez.canal, canal);
  assert.equal((await cuentaDeMeta(canal)).conexion, "conectando");
  assert.equal((await r.leer("messenger", canal, tienda))?.llave_id, otraVez.llave.id);
  assert.equal((await filas("select 1 from public.conversaciones_meta where canal_id = $1", [canal])).length, 1);
});

test("los avisos de Meta entran como hoy a la cuenta que conecto la tienda", async () => {
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  const cuenta = idDeMeta();
  const { canal } = await r.conectar(tienda, "instagram", { cuenta_id: cuenta, nombre: "@ana" }, "app");
  assert.equal((await cuentaDeMeta(canal)).pagina_id, cuenta, "sin pagina de Facebook, se contesta por la misma cuenta");
  const secreto = nuevaLlave();
  await filas("insert into vault.secrets (name, secret) values ('meta_app_secret', $1)", [secreto]);
  const recibir = async ({ firma, cuerpo }: { firma: string; cuerpo: string }) =>
    (await como<{ r: Fila }>(db, "anon", null, "select public.ingerir_webhook_meta($1, $2) as r", [firma, cuerpo]))[0]!.r;

  // Un segundo adelante: es de despues de conectarla, sin depender del milisegundo.
  const cuando = Date.now() + 1000;
  const aviso = avisoDeInstagram(secreto, cuenta, "mid_prueba_0001", cuando);
  await rechaza(recibir({ ...aviso, firma: avisoDeInstagram(nuevaLlave(), cuenta, "mid_prueba_0001", cuando).firma }), "P0401");
  await rechaza(recibir({ ...aviso, cuerpo: aviso.cuerpo.replace("Hola", "Hoy") }), "P0401");
  assert.equal((await recibir(aviso)).nuevos, 1);
  await recibir(aviso);
  assert.equal((await recibir(avisoDeInstagram(secreto, idDeMeta(), "mid_prueba_0002"))).sin_canal, 1, "una cuenta que nadie conecto no guarda nada");
  assert.equal((await filas("select 1 from public.mensajes_meta where negocio_id = $1", [tienda])).length, 1, "repetido no se duplica");

  const bandeja = async (quien: string) => {
    const leer = (tabla: string) => como<{ id: string }>(db, "authenticated", quien, `select id from public.${tabla}`);
    return { conversaciones: await leer("conversaciones_meta"), mensajes: await leer("mensajes_meta") };
  };
  const { conversaciones: [conversacion], mensajes } = await bandeja(tienda);
  assert.equal(mensajes.length, 1);
  for (const quien of [otra, ADMIN]) assert.deepEqual(await bandeja(quien), { conversaciones: [], mensajes: [] });
  const contestar = (quien: string) => r.persona<Fila>(quien, "preparar_envio_meta", { p_conversacion_id: conversacion!.id, p_texto: "Sí" });
  assert.equal((await contestar(tienda)).pagina_id, cuenta);
  for (const quien of [otra, ADMIN]) await rechaza(contestar(quien), "P0002");

  // Lo que llega despues de desconectarla ya no se guarda (20261228001000).
  assert.equal(await r.desconectar(tienda, "instagram", canal), true);
  assert.equal((await recibir(avisoDeInstagram(secreto, cuenta, "mid_prueba_0003", cuando))).sin_canal, 1);
});

// --- Lo que se limpia solo ---

test("la revision diaria trae las llaves en uso que llevan 20 horas sin revisar, la mas vieja primero", async () => {
  const tienda = await nuevaTienda(db);
  const conectadas = [
    await r.conectar(tienda, "messenger", pagina()), await r.conectar(tienda, "instagram", pagina()), await r.conectar(tienda, "whatsapp", telefono()),
  ];
  const { llave: sinConfirmar } = await r.hastaConfirmar(tienda, "messenger", [pagina()]);
  const horas = async (id: string, cuantas: number) => { await filas("update redes_privadas.llaves set comprobada_at = now() - make_interval(hours => $2) where id = $1", [id, cuantas]); };
  const porRevisar = (limite: number | null) => como(db, "service_role", null, "select * from public.llaves_de_red_por_revisar($1)", [limite]);
  assert.deepEqual(await porRevisar(50), [], "recien guardada no hace falta");
  await horas(conectadas[0]!.llave.id, 19);
  await horas(conectadas[1]!.llave.id, 30);
  await horas(conectadas[2]!.llave.id, 21);
  await horas(sinConfirmar.id, 40);
  const esperadas = ([[1, "instagram"], [2, "whatsapp"]] as const).map(([i, red]) => ({
    llave_id: conectadas[i]!.llave.id, red, canal_id: conectadas[i]!.canal, negocio_id: tienda, llave_cifrada: conectadas[i]!.llave.cifrada,
  }));
  assert.deepEqual(await porRevisar(50), esperadas);
  for (const limite of [1, 0, -5, null]) assert.deepEqual(await porRevisar(limite), esperadas.slice(0, 1), `limite ${limite}`);
  await r.anotar(conectadas[1]!.llave.id, "bien");
  assert.deepEqual(await porRevisar(50), esperadas.slice(1), "la que ya se reviso sale de la lista");
});

test("lo que nadie termina se vence cada 10 minutos, y el servidor tambien puede pedirlo", async () => {
  assert.deepEqual(recienPuesta.tareas, [TAREA]);
  assert.ok((await foto(db)).tareas.includes(TAREA), "y sigue, junto a las de las que siguieron");
  const [tienda, cuenta] = [await nuevaTienda(db), pagina()];
  const { viaje: vigente, llave: vigenteLlave } = await r.hastaConfirmar(tienda, "messenger", [cuenta]);
  const { viaje: tarde, llave: tardeLlave } = await r.hastaConfirmar(tienda, "messenger", [cuenta]);
  const sinAbrir = await r.empezar(tienda, "messenger");
  const { viaje: terminado, llave: enUso } = await r.conectar(tienda, "whatsapp", telefono());
  const { viaje: sinViaje, llave: suelta } = await r.hastaConfirmar(tienda, "instagram", [pagina()]);
  for (const viaje of [tarde, sinAbrir, terminado]) await vencido(viaje);
  await filas("delete from redes_privadas.intentos where id = $1", [sinViaje.intento]);
  assert.equal(await r.ver(tienda, tarde.comprobante), null);
  await rechaza(r.terminar(tarde, cuenta.cuenta_id), "55000", TEXTOS.yaNoVale);

  await r.vencer();
  for (const viaje of [tarde, sinAbrir]) assert.deepEqual(await intento(viaje.intento), { paso: "fallido", motivo: "vencida", opciones: [] });
  for (const { id } of [tardeLlave, suelta]) assert.deepEqual(await llave(id), { estado: "retirada", retirada_por: "vencio_sin_terminar", llave_cifrada: null });
  assert.equal((await intento(vigente.intento)).paso, "por_confirmar");
  assert.equal((await intento(terminado.intento)).paso, "terminado");
  assert.deepEqual([(await llave(vigenteLlave.id)).estado, (await llave(enUso.id)).estado], ["pendiente", "activa"]);
  assert.ok(await r.terminar(vigente, cuenta.cuenta_id));
});

test("con la cuenta se van su lugar en el piloto, sus viajes, sus llaves y sus canales", async () => {
  const tienda = await nuevaTienda(db);
  await r.conectar(tienda, "messenger", pagina());
  await r.conectar(tienda, "whatsapp", telefono());
  await r.hastaConfirmar(tienda, "instagram", [pagina()]);
  const cuantas = () => sola(`select (select count(*)::int from redes_privadas.habilitados where negocio_id = $1) as piloto,
    (select count(*)::int from redes_privadas.intentos where negocio_id = $1) as viajes,
    (select count(*)::int from redes_privadas.llaves where negocio_id = $1) as llaves,
    (select count(*)::int from public.canales_meta where negocio_id = $1) + (select count(*)::int from public.canales_whatsapp where negocio_id = $1) as canales`, [tienda]);
  assert.deepEqual(await cuantas(), { piloto: 1, viajes: 3, llaves: 3, canales: 2 });
  await filas("delete from public.profiles where id = $1", [tienda]);
  assert.deepEqual(await cuantas(), { piloto: 0, viajes: 0, llaves: 0, canales: 0 });

  // Y la de quien la metio al piloto se puede ir sin sacarla.
  const [del, otraTienda] = [await nuevaTienda(db), await nuevaTienda(db, { piloto: false })];
  await filas("insert into public.user_roles values ($1, 'admin')", [del]);
  await r.servidor("habilitar_redes_de_vendedor", { p_actor_id: del, p_negocio_id: otraTienda, p_habilitado: true });
  await filas("delete from public.profiles where id = $1", [del]);
  assert.equal(await r.persona(otraTienda, "puedo_conectar_redes"), true);
});

// --- Aplicarla y quitarla ---

/** Lo guardado en las tablas que la migracion crea o cambia, ademas de su forma. */
const todo = async (base: PGlite) => ({
  ...(await foto(base)),
  guardado: await Promise.all([...TABLAS, "public.canales_whatsapp", "public.canales_meta"].map((tabla) => filas(`select * from ${tabla} order by 1`, [], base))),
});

test("aplicarla otra vez, ya con cuentas conectadas, no cambia nada", async () => {
  // Aparte: con las que siguieron puestas ya no se repite, y se detiene sola.
  const base = await crearBaseDeRedes();
  try {
    await conectarPorElEquipo(base);
    await aplicar(base, MIGRACION);
    const pasos = pasosEn(base, cofre);
    await pasos.conectar(await nuevaTienda(base), "messenger", pagina());
    await pasos.hastaConfirmar(await nuevaTienda(base), "whatsapp", [telefono()]);
    const primera = await todo(base);
    assert.ok(primera.guardado.every((tabla) => tabla.length > 0));
    await aplicar(base, MIGRACION);
    assert.deepEqual(await todo(base), primera);
  } finally {
    await base.close();
  }
});

test("sin las bandejas, o si la tarea que vence los viajes no queda programada, no se aplica nada", async () => {
  const vacia = await PGlite.create();
  try {
    await rechaza(aplicar(vacia, MIGRACION), "P0001", /^Faltan las bandejas/);
  } finally {
    await vacia.close();
  }
  const base = await crearBaseDeRedes();
  try {
    await base.exec("create or replace function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as 'select 1::bigint'");
    const sinProgramar = await foto(base);
    await rechaza(aplicar(base, MIGRACION), "P0001", /vencer-conexiones-de-red/);
    assert.deepEqual(await foto(base), sinProgramar);
    await base.exec("drop schema cron cascade");
    await rechaza(aplicar(base, MIGRACION), "P0001", /pg_cron/);
    assert.deepEqual(await filas("select to_regnamespace('redes_privadas') as esquema", [], base), [{ esquema: null }]);
  } finally {
    await base.close();
  }
});

test("la reversion deja la base como estaba, se puede repetir, y la migracion vuelve a entrar", async () => {
  const base = await crearBaseDeRedes();
  try {
    const { tienda } = await conectarPorElEquipo(base);
    const [sinMigrar, suyos] = [await foto(base), await canalesDe(tienda, base)];
    await aplicar(base, MIGRACION);
    const conectada = await nuevaTienda(base);
    const { canal } = await pasosEn(base, cofre).conectar(conectada, "messenger", pagina());
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION);
      assert.deepEqual(await foto(base), sinMigrar);
      assert.deepEqual(await canalesDe(tienda, base), suyos);
      assert.deepEqual((await canalesDe(conectada, base)).map(({ canal: fila }) => (fila as Fila).id), [canal], "el canal se queda; sin llave, es como uno del equipo");
    }
    await aplicar(base, MIGRACION);
    assert.deepEqual((await foto(base)).tareas, [TAREA]);
  } finally {
    await base.close();
  }
});
