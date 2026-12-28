// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231001100_borrar_en_las_redes: la tienda borra un mensaje, una conversacion o una cuenta con todo lo suyo, y lo
// borrado no regresa aunque Meta repita sus avisos. Cada noche se va lo que ya no debe estar: las cuentas que su tienda solto
// hace mas de 30 dias, las conversaciones vacias y lo de quien pidio en Meta que se borre lo suyo. Lo que pasa con los avisos
// que se guardan de WhatsApp, y lo que borra el equipo a mano, en test-borrar-avisos-de-whatsapp-sql.ts.
//
//   pnpm exec tsx scripts/test-borrar-en-las-redes-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { CLIENTA, conversacionesEn, hace, nuevoId, tabla, unico, type Suceso, type Suya } from "./lib/conversaciones-de-redes";
import { MOTIVOS, revisarLimpieza } from "./lib/limpieza-de-redes.mjs";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, AL_DIA, AUTOMATICAS, AVISOS, A_TODOS, BORRAR, CITAS, CON_CLAVE, DESCONECTAR, EN_EL_PANEL, MIGRACION, PAPELES, REVERSION_DE_AL_DIA,
  REVERSION_DE_AUTOMATICAS, REVERSION_DE_AVISOS, REVERSION_DE_BORRAR, REVERSION_DE_CITAS, REVERSION_DE_DESCONECTAR,
  REVERSION_DE_EN_EL_PANEL, SOLTAR, TEXTOS,
  avisoDeCuentaDeWhatsApp, avisoDeWhatsApp, cargarCofre, crearBaseDeRedes, foto, idDeMeta, lasQueSiguen, llamar, nuevaLlave, nuevaTienda,
  rechaza, type Fila, type Papel, type Red,
} from "./lib/pglite-redes";

const LAS_TRES = ["whatsapp", "instagram", "messenger"] as const;
const LAS_DOS = ["instagram", "messenger"] as const;
const SECRETO = nuevaLlave();
const [MINUTO, HORA, DIA] = [60_000, 3_600_000, 86_400_000];
const TAREA = "limpiar-mis-redes";
const EN_CAMINO = "Ese mensaje se está enviando. Espera un momento.";
const ESTA_CUENTA = "Esta cuenta la conectó su tienda: solo ella la desconecta, desde «Mis redes». Aquí la puedes pausar.";
const LA_CONECTO_SU_TIENDA: Record<Red, string> = {
  whatsapp: "Este número lo conectó su tienda: solo ella lo desconecta, desde «Mis redes». Aquí lo puedes pausar.",
  instagram: ESTA_CUENTA, messenger: ESTA_CUENTA,
};

/** Las que parten de las funciones de esta, con su reversion, en el orden en que se aplican. */
const ENCIMA = new Map([
  [AUTOMATICAS, REVERSION_DE_AUTOMATICAS], [EN_EL_PANEL, REVERSION_DE_EN_EL_PANEL], [CITAS, REVERSION_DE_CITAS], [DESCONECTAR, REVERSION_DE_DESCONECTAR],
]);

/** La base con todo, y la misma sin esta migracion: para comparar lo que hace cada una. */
let db: PGlite;
let deAntes: PGlite;
type Conversaciones = ReturnType<typeof conversacionesEn>;
let r: Conversaciones;
let antes: Conversaciones;

async function crear(): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  // El pg_cron de mentira no numera sus tareas ni guarda sus corridas, y la alarma de la limpieza las lee.
  await base.exec(`alter table cron.job add column jobid bigint generated always as identity;
    create table cron.job_run_details (jobid bigint, runid bigint generated always as identity, status text, start_time timestamptz)`);
  await base.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1), ('whatsapp_app_secret', $1)", [SECRETO]);
  for (const migracion of [MIGRACION, SOLTAR, AVISOS, AL_DIA, A_TODOS, CON_CLAVE]) await aplicar(base, migracion);
  return base;
}

before(async () => {
  const cofre = await cargarCofre();
  [db, deAntes] = [await crear(), await crear()];
  await aplicar(db, BORRAR);
  // Las que siguieron van en las dos: asi, entre una y otra, lo que cambia es solo de esta. Menos las que se ponen encima de esta,
  // que en la base de antes no caben: se revierten antes de comparar.
  for (const siguiente of lasQueSiguen(BORRAR)) {
    for (const base of ENCIMA.has(siguiente) ? [db] : [db, deAntes]) await aplicar(base, siguiente);
  }
  [r, antes] = [conversacionesEn(db, cofre, SECRETO), conversacionesEn(deAntes, cofre, SECRETO)];
});
after(async () => { await Promise.all([db?.close(), deAntes?.close()]); });

const otraPersona = (red: Red) => `${CLIENTA[red].slice(0, -1)}2`;
const canalDe = async ({ red, canal }: Suya) => (await r.filas(`select * from ${tabla(red, "canales")} where id = $1`, [canal]))[0];
const VACIA = {
  nombre_perfil: null, usuario_perfil: null, ultimo_mensaje_texto: null, ultimo_mensaje_at: null, ultimo_entrante_at: null, no_leidos: 0,
};
const loQueDice = (conversacion: Fila | undefined) =>
  Object.fromEntries(Object.keys(VACIA).map((columna) => [columna, conversacion?.[columna]]));
const textos = async (suya: Suya) => (await r.mensajes(suya)).map(({ texto }) => texto);

// --- Un mensaje ---

for (const red of LAS_TRES) {
  test(`${red}: borrar un mensaje deja la misma huella que si lo borra quien lo escribio, y lo que decia no queda en ningun lado`, async () => {
    const [laTiendaBorra, laClientaBorra] = [await r.conCuenta(red), await r.conCuenta(red)];
    const dijo = [unico("Vivo en Reforma"), unico("Mi telefono es")];
    const ids = [nuevoId(), nuevoId()];
    const horas = [hace(3 * MINUTO), hace(2 * MINUTO)];
    for (const [i, suya] of [laTiendaBorra, laClientaBorra].entries()) {
      for (const [j, dice] of dijo.entries()) await r.pasa(suya, { que: "escribe", id: `${ids[j]}.${i}`, dice, cuando: horas[j] });
    }
    assert.equal((await r.dondeDice(dijo[0]!)).length, red === "whatsapp" ? 2 : 1, "WhatsApp lo guarda ademas en el aviso");

    for (const [i, id] of ids.entries()) {
      assert.equal(await r.borrarMensaje(laTiendaBorra, (await r.mensajes(laTiendaBorra))[i]!.id), true);
      assert.equal(await r.pasa(laClientaBorra, { que: "retira", id: `${id}.1` }), "eliminados");
      const queda = await r.comoSeVe(laTiendaBorra);
      assert.deepEqual(queda, await r.comoSeVe(laClientaBorra));
      assert.equal(queda.hilo.length, 2, "el hueco sigue");
      if (i === 0) assert.equal(queda.lista[0]!.ultimo_mensaje_texto, dijo[1], "el ultimo sigue siendo el ultimo");
    }
    for (const texto of dijo) assert.deepEqual(await r.dondeDice(texto), []);
  });

  test(`${red}: lo que Meta repita o mande tarde de un mensaje borrado no lo regresa`, async () => {
    const suya = await r.conCuenta(red);
    const [deElla, deLaTienda] = [nuevoId(), nuevoId()];
    const [dijo, dijimos, corrigio] = [unico("Vivo en"), unico("Te lo llevo a"), unico("Perdon, vivo en")];
    const llegaron: Suceso[] = [
      { que: "escribe", id: deElla, dice: dijo, cuando: hace(3 * MINUTO) },
      { que: "contesta", id: deLaTienda, dice: dijimos, cuando: hace(2 * MINUTO) },
    ];
    for (const suceso of llegaron) await r.pasa(suya, suceso);
    for (const { id } of await r.mensajes(suya)) assert.equal(await r.borrarMensaje(suya, id), true);
    const huella = await r.comoSeVe(suya);
    const tardios: Suceso[] = [
      ...llegaron, { que: "edita", id: deElla, dice: corrigio, cuando: hace(MINUTO) }, { que: "entregado", id: deLaTienda },
      { que: "leyo", id: deLaTienda }, { que: "retira", id: deElla },
    ];
    for (const tardio of tardios) {
      await r.pasa(suya, tardio);
      assert.deepEqual(await r.comoSeVe(suya), huella, tardio.que);
    }
    for (const texto of [dijo, dijimos, corrigio]) assert.deepEqual(await r.dondeDice(texto), []);
  });

  test(`${red}: el que se envio desde VICINO se borra en cuanto sale, no antes`, async () => {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe", cuando: hace(MINUTO) });
    const [texto, id] = [unico("Te lo aparto"), nuevoId()];
    const mensaje = await r.preparar(suya, (await r.laConversacion(suya)).id, texto);
    const estaba = await r.comoSeVe(suya);
    await rechaza(r.borrarMensaje(suya, mensaje), "55000", EN_CAMINO);
    assert.deepEqual(await r.comoSeVe(suya), estaba);

    assert.equal(await r.cerrar(suya, mensaje, id), true);
    assert.equal(await r.borrarMensaje(suya, mensaje), true);
    if (red !== "whatsapp") await r.pasa(suya, { que: "contesta", id, dice: texto });
    await r.pasa(suya, { que: "leyo", id });
    assert.deepEqual(await r.dondeDice(texto), []);
    assert.deepEqual(await textos(suya), ["Hola", null]);
  });

  test(`${red}: el que se quedo a medias tambien se borra, y lo que llegue tarde de el no lo regresa`, async () => {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe", cuando: hace(10 * MINUTO) });
    const [texto, id] = [unico("Te lo aparto"), nuevoId()];
    const mensaje = await r.preparar(suya, (await r.laConversacion(suya)).id, texto);
    await r.filas(`update ${tabla(red, "mensajes")} set created_at = now() - interval '3 minutes', marca_tiempo = now() - interval '3 minutes' where id = $1`, [mensaje]);
    assert.equal(await r.borrarMensaje(suya, mensaje), true);

    // Lo que la tienda escriba mientras tanto desde su telefono es otro mensaje.
    const desdeSuTelefono = unico("Ya voy para alla");
    assert.equal(await r.pasa(suya, { que: "contesta", dice: desdeSuTelefono }), "ecos");
    if (red !== "whatsapp") {
      await r.pasa(suya, { que: "contesta", id, dice: texto, cuando: hace(3 * MINUTO - 2000) });
      assert.deepEqual(await r.dondeDice(texto), [], "antes de que nadie lo cierre");
    }
    await r.cerrar(suya, mensaje, id);
    await r.pasa(suya, { que: "leyo", id });
    assert.deepEqual(await r.dondeDice(texto), []);
    assert.deepEqual(await textos(suya), ["Hola", null, desdeSuTelefono]);
    assert.equal((await r.laConversacion(suya)).ultimo_mensaje_texto, desdeSuTelefono);
  });
}

// --- Una conversacion ---

for (const red of LAS_TRES) {
  test(`${red}: borrar una conversacion la deja vacia, sin nada de lo que decia; las demas siguen`, async () => {
    const suya = await r.conCuenta(red);
    const [nombre, dijo, dijimos] = [unico("Lupe"), unico("Vivo en"), unico("Te lo llevo a")];
    await r.pasa(suya, { que: "escribe", dice: dijo, cuando: hace(3 * MINUTO), nombre });
    const { id } = await r.laConversacion(suya);
    if (red !== "whatsapp") {
      assert.equal(await r.deLaTienda(suya, "guardar_perfil_conversacion_meta", { p_conversacion_id: id, p_nombre: nombre, p_usuario: "lupe.prueba" }), true);
    }
    await r.pasa(suya, { que: "contesta", dice: dijimos, cuando: hace(2 * MINUTO) });
    await r.pasa(suya, { que: "leyo", cuando: hace(2 * MINUTO) });
    await r.pasa(suya, { que: "escribe", dice: dijo, cuando: hace(MINUTO), nombre });
    await r.pasa(suya, { que: "escribe", dice: "Buenas", de: otraPersona(red), nombre: "Otra" });
    const [llena, laOtra] = await r.conversaciones(suya);
    assert.deepEqual([llena!.id, llena!.nombre_perfil, llena!.no_leidos], [id, nombre, 1]);

    assert.equal(await r.borrarConversacion(suya, id), true);
    const quedaron = await r.conversaciones(suya);
    const vacia = quedaron.find((una) => una.id === id)!;
    assert.deepEqual(loQueDice(vacia), VACIA);
    assert.deepEqual(vacia.borrada_hasta, llena!.ultimo_mensaje_at, "hasta lo ultimo que se borro");
    if (red !== "whatsapp") assert.deepEqual([vacia.entregado_hasta, vacia.leido_hasta], [null, null]);
    assert.deepEqual(quedaron.find((una) => una.id !== id), laOtra);
    assert.deepEqual(await textos(suya), ["Buenas"]);
    for (const algo of [nombre, "lupe.prueba", dijo, dijimos]) assert.deepEqual(await r.dondeDice(algo), [], algo);
  });

  test(`${red}: una conversacion borrada no regresa, aunque Meta repita todo lo que mando`, async () => {
    const suya = await r.conCuenta(red);
    const [uno, dos, tres] = [nuevoId(), nuevoId(), nuevoId()];
    const [dijo, dijimos, corrigio] = [unico("Vivo en"), unico("Te lo llevo a"), unico("Perdon, vivo en")];
    const ultima = hace(5 * MINUTO);
    const llegaron: Suceso[] = [
      { que: "escribe", id: uno, dice: dijo, cuando: hace(2 * HORA), nombre: dijo },
      { que: "edita", id: uno, dice: corrigio, cuando: hace(2 * HORA - 10 * MINUTO) },
      { que: "contesta", id: dos, dice: dijimos, cuando: hace(HORA) },
      { que: "leyo", id: dos, cuando: hace(HORA - MINUTO) },
      { que: "escribe", id: tres, dice: dijo, cuando: ultima, nombre: dijo },
    ];
    for (const suceso of llegaron) await r.pasa(suya, suceso);
    assert.equal(await r.borrarConversacion(suya, (await r.laConversacion(suya)).id), true);
    const vacia = (await r.conversaciones(suya)).map(sinLaHoraDelCambio);
    const tardios: Suceso[] = [
      ...llegaron,
      // Con otra hora: una edicion trae la suya, y lo que salio de VICINO la de Meta, un poco despues de la nuestra.
      { que: "edita", id: tres, dice: corrigio, cuando: ultima + 14 * MINUTO },
      { que: "contesta", dice: dijimos, cuando: ultima + 5000 },
      { que: "escribe", dice: dijo, cuando: ultima - MINUTO },
    ];
    for (const tardio of tardios) {
      const contado = await r.pasa(suya, tardio);
      assert.ok(["ignorados", "estados_sin_mensaje"].includes(contado), `${tardio.que}: ${contado}`);
      assert.deepEqual((await r.conversaciones(suya)).map(sinLaHoraDelCambio), vacia, tardio.que);
      assert.deepEqual(await r.mensajes(suya), [], tardio.que);
    }

    // Lo que ella retire despues deja un hueco sin texto y no abre la conversacion. Ni el original, si llega detras.
    for (const original of [llegaron.at(-1)!, llegaron[0]!]) {
      assert.equal(await r.pasa(suya, { que: "retira", id: original.id }), "eliminados");
      await r.pasa(suya, original);
      assert.deepEqual((await r.conversaciones(suya)).map(sinLaHoraDelCambio), vacia, original.id);
    }
    assert.deepEqual(await textos(suya), [null, null]);
    for (const texto of [dijo, dijimos, corrigio]) assert.deepEqual(await r.dondeDice(texto), [], texto);
  });

  test(`${red}: lo que ella escriba despues abre la conversacion otra vez, sin lo borrado`, async () => {
    const suya = await r.conCuenta(red);
    const [dijo, nombre] = [unico("Vivo en"), unico("Lupe")];
    const viejo: Suceso = { que: "escribe", id: nuevoId(), dice: dijo, cuando: hace(3 * MINUTO), nombre };
    await r.pasa(suya, viejo);
    const { id } = await r.laConversacion(suya);
    assert.equal(await r.borrarConversacion(suya, id), true);
    // Lo escribio antes de que la tienda borrara, pero Meta lo entrega hasta ahora: nadie lo ha visto.
    assert.equal(await r.pasa(suya, { que: "escribe", dice: "¿Sigues ahi?", cuando: hace(2 * MINUTO), nombre }), "nuevos");
    const abierta = await r.laConversacion(suya);
    assert.deepEqual([abierta.id, abierta.ultimo_mensaje_texto, abierta.no_leidos], [id, "¿Sigues ahi?", 1]);
    if (red === "whatsapp") assert.equal(abierta.nombre_perfil, nombre);
    else assert.equal(abierta.perfil_consultado_at, null, "su nombre se le vuelve a pedir a Meta");

    assert.equal(await r.pasa(suya, viejo), "ignorados");
    // Ni el hueco de algo que ella retire de lo borrado pasa por lo ultimo que se dijeron.
    assert.equal(await r.pasa(suya, { que: "retira", id: viejo.id }), "eliminados");
    assert.equal((await r.laConversacion(suya)).ultimo_mensaje_texto, "¿Sigues ahi?");
    assert.ok(await r.preparar(suya, id, "Aqui estoy"), "y se le puede contestar");
    assert.deepEqual(await textos(suya), [null, "¿Sigues ahi?", "Aqui estoy"]);
    assert.deepEqual(await r.dondeDice(dijo), []);

    assert.equal(await r.borrarConversacion(suya, id), true, "y borrar otra vez");
    assert.deepEqual(loQueDice(await r.laConversacion(suya)), VACIA);
    assert.deepEqual(await r.mensajes(suya), []);
  });

  test(`${red}: lo que ella escriba con la pregunta de borrar abierta se queda; lo que mande la tienda, no`, async () => {
    for (const escribeElla of [true, false]) {
      const suya = await r.conCuenta(red);
      const [dijo, dijimos] = [unico("Vivo en"), unico("Te lo llevo a")];
      await r.pasa(suya, { que: "escribe", dice: dijo, cuando: hace(3 * MINUTO) });
      const { id, ultimo_mensaje_at: aLaVista } = await r.laConversacion(suya);
      await r.pasa(suya, { que: "contesta", dice: dijimos, cuando: hace(2 * MINUTO) });
      if (escribeElla) await r.pasa(suya, { que: "escribe", dice: "¿Sigues ahi?", cuando: hace(MINUTO) });
      else await r.preparar(suya, id, dijimos);

      assert.equal(await r.borrarConversacion(suya, id, aLaVista), true);
      const queda = await r.laConversacion(suya);
      assert.deepEqual([queda.id, queda.ultimo_mensaje_texto, queda.no_leidos], escribeElla ? [id, "¿Sigues ahi?", 1] : [id, null, 0]);
      assert.deepEqual(await textos(suya), escribeElla ? ["¿Sigues ahi?"] : []);
      for (const texto of [dijo, dijimos]) assert.deepEqual(await r.dondeDice(texto), []);
      if (escribeElla) assert.ok(await r.preparar(suya, id, "Aqui estoy"), "y se le puede contestar");
    }
  });

  test(`${red}: con un envio a medio camino tambien se borra, y ese envio no la abre`, async () => {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe", cuando: hace(MINUTO) });
    const { id } = await r.laConversacion(suya);
    const [texto, suId] = [unico("Te lo aparto"), nuevoId()];
    const mensaje = await r.preparar(suya, id, texto);
    assert.equal(await r.borrarConversacion(suya, id), true);
    const vacia = await r.conversaciones(suya);
    assert.equal(await r.cerrar(suya, mensaje, suId), false);
    await r.pasa(suya, { que: "contesta", id: suId, dice: texto, cuando: hace(-5000) });
    await r.pasa(suya, { que: "entregado", id: suId });
    assert.deepEqual((await r.conversaciones(suya)).map(sinLaHoraDelCambio), vacia.map(sinLaHoraDelCambio));
    assert.deepEqual(await r.mensajes(suya), []);
    assert.deepEqual(await r.dondeDice(texto), []);
  });

  test(`${red}: la limpieza de los 180 dias no se lleva la marca de una conversacion vieja que se acaba de borrar`, async () => {
    const suya = await r.conCuenta(red);
    const suceso: Suceso = { que: "escribe", id: nuevoId(), cuando: hace(DIA) };
    await r.pasa(suya, suceso);
    const { id } = await r.laConversacion(suya);
    await r.filas(`update ${tabla(red, "conversaciones")} set created_at = now() - interval '200 days' where id = $1`, [id]);
    assert.equal(await r.borrarConversacion(suya, id), true);
    const archivo = red === "whatsapp" ? "20261217100000_bandeja_whatsapp.sql" : "20261222235500_bandeja_meta.sql";
    const limpieza = new RegExp(`\\$\\$(DELETE FROM ${tabla(red, "conversaciones")} c [^$]+)\\$\\$`).exec(await leerDelRepo(`supabase/migrations/${archivo}`));
    assert.ok(limpieza?.[1], `${archivo} ya no trae su limpieza`);
    await r.filas(limpieza[1]);
    assert.equal(await r.pasa(suya, suceso), "ignorados");
    assert.deepEqual(loQueDice(await r.laConversacion(suya)), VACIA);
  });
}

test("instagram y messenger: el nombre que se le pidio a Meta antes de borrar ya no se guarda", async () => {
  for (const red of LAS_DOS) {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe" });
    const { id } = await r.laConversacion(suya);
    await r.borrarConversacion(suya, id);
    assert.notEqual((await r.laConversacion(suya)).perfil_consultado_at, null, "ni se le vuelve a pedir");
    assert.equal(await r.deLaTienda(suya, "guardar_perfil_conversacion_meta", { p_conversacion_id: id, p_nombre: "Lupe", p_usuario: "lupe" }), false);
    assert.deepEqual(loQueDice(await r.laConversacion(suya)), VACIA);
  }
});

test("instagram y messenger: lo que ella anule despues no regresa una conversacion vieja que se borro, ni su nombre", async () => {
  for (const red of LAS_DOS) {
    const suya = await r.conCuenta(red);
    const suceso: Suceso = { que: "escribe", id: nuevoId(), cuando: hace(20 * DIA) };
    await r.pasa(suya, suceso);
    await r.borrarConversacion(suya, (await r.laConversacion(suya)).id);
    await r.limpiar();
    assert.deepEqual(await r.conversaciones(suya), [], "de tan vieja, ni su fila hace falta");
    // Un mensaje se puede anular meses despues, y Meta lo avisa con la hora de ahora.
    for (let vez = 0; vez < 2; vez++) assert.equal(await r.pasa(suya, { que: "retira", id: suceso.id }), "eliminados");
    await r.pasa(suya, { que: "leyo", id: suceso.id });
    const vacia = await r.laConversacion(suya);
    assert.deepEqual(loQueDice(vacia), VACIA);
    assert.notEqual(vacia.perfil_consultado_at, null, "su nombre no se le pide a Meta");
    assert.equal(await r.pasa(suya, suceso), "ignorados", "ni el original, si llega detras");

    assert.equal(await r.pasa(suya, { que: "escribe", dice: "Hola otra vez" }), "nuevos");
    const abierta = await r.laConversacion(suya);
    assert.deepEqual([abierta.ultimo_mensaje_texto, abierta.no_leidos, abierta.perfil_consultado_at], ["Hola otra vez", 1, null]);
  }
});

test("instagram y messenger: si la tienda le escribe primero, la conversacion borrada se abre y su nombre se vuelve a pedir", async () => {
  for (const red of LAS_DOS) {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe", cuando: hace(HORA) });
    const { id } = await r.laConversacion(suya);
    const guardarNombre = () => r.deLaTienda(suya, "guardar_perfil_conversacion_meta", { p_conversacion_id: id, p_nombre: "Lupe", p_usuario: "lupe" });
    await guardarNombre();
    await r.borrarConversacion(suya, id);
    assert.equal(await r.pasa(suya, { que: "contesta", dice: "Ya esta tu pedido" }), "ecos");
    const abierta = await r.laConversacion(suya);
    assert.deepEqual([abierta.ultimo_mensaje_texto, abierta.nombre_perfil, abierta.perfil_consultado_at], ["Ya esta tu pedido", null, null]);
    assert.equal(await guardarNombre(), true);
    // Con lo que siga mandando ya no: se tiene.
    const { perfil_consultado_at } = await r.laConversacion(suya);
    await r.pasa(suya, { que: "contesta", dice: "Pasa cuando quieras" });
    assert.deepEqual((await r.laConversacion(suya)).perfil_consultado_at, perfil_consultado_at);
  }
});

test("whatsapp: tampoco regresa si el aviso trae su numero escrito de otra forma, o solo su identificador", async () => {
  const suya = await r.conCuenta("whatsapp");
  const [bsuid, dijo] = ["MX.13491208655302741918", unico("Vivo en")];
  const suceso: Suceso = { que: "escribe", id: nuevoId(), dice: dijo, cuando: hace(HORA), de: "5212220000003", bsuid };
  await r.pasa(suya, suceso);
  await r.borrarConversacion(suya, (await r.laConversacion(suya)).id);
  for (const quien of [{ de: "522220000003", bsuid: undefined }, { de: null }, {}]) {
    assert.equal(await r.pasa(suya, { ...suceso, ...quien }), "ignorados");
    assert.deepEqual(loQueDice(await r.laConversacion(suya)), VACIA);
  }
  assert.deepEqual(await r.dondeDice(dijo), []);
});

test("whatsapp: un cambio de numero repetido tampoco vuelve a la conversacion borrada", async () => {
  const suya = await r.conCuenta("whatsapp");
  await r.pasa(suya, { que: "escribe", cuando: hace(HORA), de: "5212220000006" });
  const cambio = { id: nuevoId(), from: "5212220000006", timestamp: String(Math.floor(hace(MINUTO) / 1000)), type: "system",
    system: { type: "user_changed_number", wa_id: "5212220000007", body: "Lupe cambio de numero" } };
  // Con el identificador de la persona, que no cambia: con el se le sigue encontrando.
  const bsuid = "MX.13491208655302741920";
  await r.pasa(suya, { que: "escribe", cuando: hace(HORA), de: "5212220000006", bsuid });
  const avisar = () => r.recibir("whatsapp", avisoDeWhatsApp(SECRETO, [{ numero: suya.cuenta.cuenta_id, value: { messages: [{ ...cambio, from_user_id: bsuid }] } }]));
  assert.equal(await avisar(), "nuevos");
  await r.borrarConversacion(suya, (await r.laConversacion(suya)).id);
  assert.equal(await avisar(), "ignorados");
  assert.deepEqual(await r.mensajes(suya), []);
  assert.deepEqual(await r.dondeDice("Lupe cambio de numero"), []);
});

test("whatsapp: al juntarse las dos conversaciones de una persona, lo borrado en una no regresa por la otra", async () => {
  const suya = await r.conCuenta("whatsapp");
  const [de, bsuid] = ["5212220000004", "MX.13491208655302741919"];
  const [borrado, vivo] = [unico("Vivo en"), unico("Quiero dos")];
  const suceso: Suceso = { que: "escribe", id: nuevoId(), dice: borrado, cuando: hace(HORA), de: null, bsuid };
  await r.pasa(suya, { que: "escribe", dice: vivo, cuando: hace(2 * HORA), de });
  await r.pasa(suya, suceso);
  const abierta = (await r.conversaciones(suya)).find((una) => una.bsuid === bsuid)!.id as string;
  await r.borrarConversacion(suya, abierta);
  await r.pasa(suya, { que: "escribe", dice: "¿Siguen ahi?", de, bsuid });
  const queda = (await r.conversaciones(suya)).find((una) => una.unida_a === null)!;
  assert.deepEqual([queda.wa_id, queda.bsuid], [de, bsuid]);
  assert.equal(await r.pasa(suya, suceso), "ignorados");
  assert.deepEqual(await textos(suya), [vivo, "¿Siguen ahi?"]);
  assert.deepEqual(await r.dondeDice(borrado), []);

  // Quien tenia abierta la que se junto borra la que quedo.
  assert.equal(await r.borrarConversacion(suya, abierta), true);
  assert.deepEqual(await r.mensajes(suya), []);
  assert.deepEqual(loQueDice((await r.conversaciones(suya)).find((una) => una.unida_a === null)), VACIA);
});

test("whatsapp: si un aviso trae lo borrado junto con algo nuevo, entra lo nuevo y no se queda el aviso", async () => {
  const suya = await r.conCuenta("whatsapp");
  const [id, dijo, cuando] = [nuevoId(), unico("Vivo en"), hace(HORA)];
  await r.pasa(suya, { que: "escribe", id, dice: dijo, cuando });
  await r.borrarConversacion(suya, (await r.laConversacion(suya)).id);
  const messages = [enUnAviso(CLIENTA.whatsapp, dijo, cuando, id), enUnAviso(otraPersona("whatsapp"), "Buenas")];
  assert.equal(await r.recibir("whatsapp", avisoDeWhatsApp(SECRETO, [{ numero: suya.cuenta.cuenta_id, value: { messages } }])), "nuevos,ignorados");
  assert.deepEqual(await textos(suya), ["Buenas"]);
  assert.deepEqual(await r.dondeDice(dijo), []);
});

/** Una conversacion se puede tocar sin que cambie nada de lo que dice. */
function sinLaHoraDelCambio({ updated_at: _, ...conversacion }: Fila): Fila {
  return conversacion;
}
/** Un mensaje de WhatsApp como va dentro de un aviso. */
function enUnAviso(from: string, body: string, cuando = Date.now(), id = nuevoId()): Fila {
  return { id, from, timestamp: String(Math.floor(cuando / 1000)), type: "text", text: { body } };
}

// --- Lo que contesta desde su telefono ---

for (const red of LAS_TRES) {
  test(`${red}: contestar desde el telefono la deja leida, solo si fue despues de lo ultimo que le escribieron`, async () => {
    const suya = await r.conCuenta(red);
    const sinLeer = async () => (await r.laConversacion(suya)).no_leidos;
    const ultimo = hace(5 * MINUTO);
    for (const cuando of [hace(10 * MINUTO), ultimo]) await r.pasa(suya, { que: "escribe", cuando });
    const atrasado: Suceso = { que: "contesta", id: nuevoId(), cuando: hace(7 * MINUTO) };
    // A la misma hora no se sabe cual fue primero.
    for (const contesta of [atrasado, { que: "contesta", cuando: ultimo } as const]) {
      assert.equal(await r.pasa(suya, contesta), "ecos");
      assert.equal(await sinLeer(), 2);
    }
    const contesto: Suceso = { que: "contesta", id: nuevoId(), cuando: hace(3 * MINUTO) };
    assert.equal(await r.pasa(suya, contesto), "ecos");
    assert.equal(await sinLeer(), 0);

    await r.pasa(suya, { que: "escribe", cuando: hace(MINUTO) });
    for (const repetido of [atrasado, contesto]) await r.pasa(suya, repetido);
    // Retirar lo que mando no es contestar.
    for (const id of [contesto.id, nuevoId()]) assert.equal(await r.pasa(suya, { que: "retira", id, laTienda: true }), "eliminados");
    assert.equal(await sinLeer(), 1);
  });
}

// --- Un WhatsApp que su tienda ya solto ---

/** Uno de cada cosa que avisa WhatsApp. `id`: un mensaje que ya llego. */
const deTodo = (id: string, dice: string, cuando = Date.now()): Suceso[] => [
  { que: "escribe", dice, cuando }, { que: "escribe", dice, cuando, de: otraPersona("whatsapp") }, { que: "contesta", dice, cuando },
  { que: "edita", id, dice, cuando }, { que: "leyo", id, cuando }, { que: "retira", cuando },
];

test("whatsapp: soltado ya no guarda nada, salvo borrar lo que alguien retira", async () => {
  const suya = await r.conCuenta("whatsapp");
  const [uno, dos, dijo, dice] = [nuevoId(), nuevoId(), unico("Vivo en"), unico("Sigo aqui")];
  await r.pasa(suya, { que: "escribe", id: uno, cuando: hace(HORA) });
  await r.pasa(suya, { que: "escribe", id: dos, dice: dijo, cuando: hace(HORA) });
  assert.equal(await r.soltar(suya), true);
  const estaba = [await r.conversaciones(suya), await r.mensajes(suya)];
  for (const suceso of deTodo(uno, dice)) assert.equal(await r.pasa(suya, suceso), "sin_canal", suceso.que);
  assert.deepEqual([await r.conversaciones(suya), await r.mensajes(suya)], estaba);
  assert.deepEqual(await r.dondeDice(dice), [], "tampoco en el aviso");
  assert.equal(await r.pasa(suya, { que: "retira", id: dos }), "eliminados");
  assert.deepEqual(await r.dondeDice(dijo), []);
});

test("whatsapp: lo de antes de conectarlo no entra; lo de ese mismo segundo si", async () => {
  const [tienda, cuenta, dice] = [await nuevaTienda(db), r.otraCuenta("whatsapp"), unico("De antes")];
  const conectar = async () => (await r.pasos.conectar(tienda, "whatsapp", cuenta)).canal;
  const canal = await conectar();
  const suya: Suya = { red: "whatsapp", tienda, cuenta, canal, llave: "" };
  for (const suceso of deTodo(nuevoId(), dice, hace(3000))) assert.equal(await r.pasa(suya, suceso), "sin_canal", suceso.que);
  assert.deepEqual([await r.conversaciones(suya), await r.dondeDice(dice)], [[], []]);
  assert.equal(await r.pasa(suya, { que: "escribe", dice: "Hola", cuando: ((await canalDe(suya))!.conectada_at as Date).getTime() }), "nuevos");

  // La suelta y la vuelve a conectar: lo que paso en medio no entra, lo de ahora si.
  await r.filas("update public.canales_whatsapp set conectada_at = now() - interval '1 day' where id = $1", [canal]);
  await r.pasa(suya, { que: "escribe", dice: "¿Tienes pan?", cuando: hace(HORA) });
  await r.soltar(suya);
  assert.equal(await conectar(), canal);
  for (const suceso of deTodo(nuevoId(), dice, hace(3000))) assert.equal(await r.pasa(suya, suceso), "sin_canal", suceso.que);
  assert.equal(await r.pasa(suya, { que: "escribe", dice: "¿Ya abrieron?" }), "nuevos");
  assert.deepEqual((await textos(suya)).sort(), ["Hola", "¿Tienes pan?", "¿Ya abrieron?"]);
  // Reconectarla sin haberla soltado no mueve la fecha: lo que Meta entregue tarde sigue siendo suyo.
  const desde = (await canalDe(suya))!.conectada_at;
  await conectar();
  assert.deepEqual((await canalDe(suya))!.conectada_at, desde);
});

test("whatsapp: si dos tiendas comparten cuenta y una la suelta, de su numero no queda ni el aviso", async () => {
  const cuentas = [r.otraCuenta("whatsapp"), r.otraCuenta("whatsapp")];
  const [una, otra] = [await r.conCuenta("whatsapp", { cuenta: cuentas[0] }), await r.conCuenta("whatsapp", { cuenta: { ...cuentas[1]!, waba_id: cuentas[0]!.waba_id } })];
  await r.soltar(una);
  const dijo = unico("Vivo en");
  const cambio = ({ cuenta }: Suya, dice: string) => ({ numero: cuenta.cuenta_id, value: { messages: [enUnAviso(CLIENTA.whatsapp, dice)] } });
  assert.equal(await r.recibir("whatsapp", avisoDeWhatsApp(SECRETO, [cambio(una, dijo), cambio(otra, "Buenas")])), "nuevos,sin_canal");
  assert.deepEqual([await textos(una), await textos(otra)], [[], ["Buenas"]]);
  assert.deepEqual(await r.dondeDice(dijo), []);
});

test("whatsapp: si su tienda quita la conexion desde su telefono, queda por reconectar y se cuenta", async () => {
  const suya = await r.conCuenta("whatsapp");
  const aviso = avisoDeCuentaDeWhatsApp(SECRETO, { event: "PARTNER_REMOVED", waba_info: { waba_id: suya.cuenta.waba_id } });
  assert.equal(await r.recibir("whatsapp", aviso), "desconectados");
  assert.equal((await canalDe(suya))!.conexion, "reconectar");
});

test("whatsapp: el aviso de un numero en uso se guarda como antes, tambien si ademas repite algo que ya se sabia", async () => {
  for (const en of [antes, r]) {
    const suya = await en.delEquipo("whatsapp");
    const [id, dijo] = [nuevoId(), unico("Vivo en")];
    await en.pasa(suya, { que: "contesta", id });
    await en.pasa(suya, { que: "entregado", id });
    const yaSabido = { id, status: "delivered", timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: CLIENTA.whatsapp };
    const value = { messages: [enUnAviso(CLIENTA.whatsapp, dijo)], statuses: [yaSabido] };
    assert.equal(await en.recibir("whatsapp", avisoDeWhatsApp(SECRETO, [{ numero: suya.cuenta.cuenta_id, value }])), "nuevos");
    assert.deepEqual(await en.dondeDice(dijo), ["public.conversaciones_whatsapp", "public.eventos_webhook_whatsapp", "public.mensajes_whatsapp"]);
  }
});

test("lo que conecto el equipo recibe igual que antes, tambien en pausa", async () => {
  for (const red of LAS_TRES) {
    const [id, dice] = [nuevoId(), unico("Hola")];
    const haceUnAno = hace(365 * DIA);
    const llega: Suceso[] = [
      { que: "escribe", dice, cuando: haceUnAno }, { que: "escribe", id, dice, cuando: hace(MINUTO) }, { que: "contesta", dice, cuando: hace(2 * MINUTO) },
      { que: "edita", id, dice: `${dice} corregido`, cuando: hace(MINUTO) }, { que: "leyo", cuando: hace(MINUTO) }, { que: "retira", id, cuando: hace(MINUTO) },
    ];
    const guarda = async (en: Conversaciones) => {
      const suya = await en.delEquipo(red);
      const contados: string[] = [];
      for (const pausada of [false, true]) {
        if (pausada) await en.filas(`update ${tabla(red, "canales")} set estado = 'pausado' where id = $1`, [suya.canal]);
        for (const suceso of llega) contados.push(await en.pasa(suya, { ...suceso, id: suceso.id && `${suceso.id}.${pausada}` }));
      }
      return { contados, ...(await en.comoSeVe(suya)) };
    };
    const [ahora, como] = [await guarda(r), await guarda(antes)];
    assert.deepEqual(ahora, como, red);
    assert.ok(ahora.hilo.length === 6 && !ahora.contados.includes("sin_canal"), red);
  }
});

/** Desde el panel del equipo. */
const pausar = async ({ red, canal }: Suya, enPausa: boolean) =>
  assert.equal(await llamar(db, "authenticated", ADMIN, `cambiar_estado_canal_${red === "whatsapp" ? red : "meta"}`, { p_canal_id: canal, p_activo: !enPausa }), true);

// --- Quien puede ---

test("borrar y quitar es solo de su tienda: ni otra, ni el equipo, ni sin sesion, ni diciendo otra red", async () => {
  const otra = await nuevaTienda(db);
  for (const red of LAS_TRES) {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe" });
    const { id: conversacion } = await r.laConversacion(suya);
    const mensaje = (await r.mensajes(suya))[0]!.id;
    const estaba = async () => [await r.conversaciones(suya), await r.mensajes(suya), await canalDe(suya)];
    const todo = await estaba();
    for (const [funcion, parametro, id] of [
      ["borrar_mensaje_de_red", "p_mensaje_id", mensaje], ["borrar_conversacion_de_red", "p_conversacion_id", conversacion], ["quitar_mi_red", "p_canal_id", suya.canal],
    ] as const) {
      const loDemas = funcion === "borrar_conversacion_de_red" ? { p_hasta: "infinity" } : {};
      const pide = (papel: Papel, quien: string | null, cual: string | null = red, que: string | null = id) =>
        llamar<boolean>(db, papel, quien, funcion, { p_red: cual, [parametro]: que, ...loDemas });
      for (const quien of [otra, ADMIN]) assert.equal(await pide("authenticated", quien), false, funcion);
      for (const papel of ["anon", "service_role"] as const) await rechaza(pide(papel, null), "42501");
      await rechaza(pide("authenticated", null), "42501", "Necesitas iniciar sesión.");
      for (const cual of [...LAS_TRES.filter((una) => una !== red), "otra", null]) {
        assert.equal(await pide("authenticated", suya.tienda, cual), false, `${funcion} diciendo ${cual}`);
      }
      for (const que of [randomUUID(), null]) assert.equal(await pide("authenticated", suya.tienda, red, que), false, funcion);
      assert.deepEqual(await estaba(), todo, funcion);
    }

    // Con la cuenta suspendida tambien: borrar lo de alguien no se le niega a nadie.
    await r.filas("update public.profiles set is_hidden = true where id = $1", [suya.tienda]);
    for (const borra of [() => r.borrarMensaje(suya, mensaje), () => r.borrarConversacion(suya, conversacion)]) {
      assert.deepEqual([await borra(), await borra()], [true, true], "y repetirlo no falla");
    }
    assert.deepEqual([await r.quitar(suya), await r.quitar(suya)], [true, false]);
  }
});

test("una cuenta que conecto el equipo no la quita su tienda; sus conversaciones si las borra", async () => {
  for (const red of LAS_TRES) {
    const suya = await r.delEquipo(red);
    await r.pasa(suya, { que: "escribe" });
    assert.equal(await r.quitar(suya), false);
    assert.equal((await r.mensajes(suya)).length, 1);
    assert.equal(await r.borrarConversacion(suya, (await r.laConversacion(suya)).id), true);
    assert.equal((await r.mensajes(suya)).length, 0);
    assert.ok(await canalDe(suya));
  }
});

test("una cuenta en pausa no la quita su tienda, ni ya suelta: volver a conectarla le quitaria la pausa al equipo", async () => {
  for (const red of LAS_TRES) {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe" });
    await pausar(suya, true);
    for (const yaSuelta of [false, true]) {
      if (yaSuelta) await r.soltar(suya);
      await rechaza(r.quitar(suya), "55000", "El equipo de VICINO puso esta cuenta en pausa. Para quitarla, escríbenos.");
    }
    assert.ok(await canalDe(suya));
    assert.equal(await r.borrarConversacion(suya, (await r.laConversacion(suya)).id), true, "lo que le escribieron si lo borra");
    await pausar(suya, false);
    assert.equal(await r.quitar(suya), true);
  }
});

// --- Quitar y borrar ---

for (const red of LAS_TRES) {
  test(`${red}: quitarla se lleva todo lo suyo y la deja libre en ese momento, conectada o ya suelta`, async () => {
    const cuenta = r.otraCuenta(red);
    for (const yaSuelta of [false, true]) {
      const suya = await r.conCuenta(red, { cuenta });
      const [nombre, dijo] = [unico("Lupe"), unico("Vivo en")];
      await r.pasa(suya, { que: "escribe", dice: dijo, nombre });
      await r.pasa(suya, { que: "contesta", dice: dijo, de: otraPersona(red) });
      const deOtraRed = await r.conCuenta(red === "messenger" ? "instagram" : "messenger", { tienda: suya.tienda });
      await r.pasa(deOtraRed, { que: "escribe", dice: "Por la otra" });
      if (yaSuelta) await r.soltar(suya);
      await rechaza(r.pasos.conectar(await nuevaTienda(db), red, cuenta), "23505", TEXTOS.deOtraTienda);

      assert.equal(await r.quitar(suya), true);
      for (const algo of [nombre, dijo, suya.canal, suya.llave]) assert.deepEqual(await r.dondeDice(algo), [], algo);
      assert.deepEqual(await textos(deOtraRed), ["Por la otra"]);
      assert.equal(await r.pasa(suya, { que: "escribe", dice: dijo }), "sin_canal");
      assert.deepEqual(await r.dondeDice(dijo), []);
    }
    assert.ok(await r.pasos.conectar(await nuevaTienda(db), red, cuenta));
  });

  test(`${red}: quien se equivoco de cuenta la quita y conecta la otra; soltarla no basta`, async () => {
    const suya = await r.conCuenta(red);
    const laBuena = r.otraCuenta(red);
    const primeroQuitala = red === "whatsapp" ? TEXTOS.yaTienesNumero : TEXTOS.yaTienesCuenta;
    await rechaza(r.pasos.conectar(suya.tienda, red, laBuena), "23505", primeroQuitala);
    await r.soltar(suya);
    await rechaza(r.pasos.conectar(suya.tienda, red, laBuena), "23505", primeroQuitala);
    assert.equal(await r.quitar(suya), true);
    const { canal } = await r.pasos.conectar(suya.tienda, red, laBuena);
    assert.equal(await r.pasa({ red, cuenta: laBuena }, { que: "escribe", cuando: Date.now() + 1000 }), "nuevos");
    assert.equal((await r.conversaciones({ red, canal })).length, 1);
  });
}

// --- La limpieza de cada noche ---

for (const red of LAS_TRES) {
  test(`${red}: el dia 29 otra tienda no puede conectar la cuenta que alguien solto; el 31 si`, async () => {
    const suya = await r.conCuenta(red);
    const [otra, dijo] = [await nuevaTienda(db), unico("Vivo en")];
    await r.pasa(suya, { que: "escribe", dice: dijo });
    await r.soltarHace(suya, 29);
    await r.limpiar();
    await rechaza(r.pasos.conectar(otra, red, suya.cuenta), "23505", TEXTOS.deOtraTienda);
    assert.deepEqual(await textos(suya), [dijo]);

    await r.sueltaDesde(suya, 31);
    await rechaza(r.pasos.conectar(otra, red, suya.cuenta), "23505", TEXTOS.deOtraTienda);
    await r.limpiar();
    for (const algo of [dijo, suya.canal, suya.llave]) assert.deepEqual(await r.dondeDice(algo), [], algo);
    assert.ok(await r.pasos.conectar(otra, red, suya.cuenta));
  });

  test(`${red}: volver a conectarla el dia 10 no pierde nada`, async () => {
    const suya = await r.conCuenta(red);
    await r.pasa(suya, { que: "escribe", dice: "Aqui sigo", cuando: hace(HORA) });
    await r.soltarHace(suya, 10);
    await r.limpiar();
    const estaba = [await r.conversaciones(suya), await r.mensajes(suya)];
    assert.equal((await r.pasos.conectar(suya.tienda, red, suya.cuenta)).canal, suya.canal);
    // Aunque lleve meses como esta: cuentan los dias de estar suelta, no de estar conectada.
    for (const conexion of ["conectando", "bien", "reconectar", "falta_permiso", "mensajes_apagados"]) {
      await r.filas(`update ${tabla(red, "canales")} set conexion = $2 where id = $1`, [suya.canal, conexion]);
      await r.sueltaDesde(suya, 90);
      await r.limpiar();
      assert.deepEqual([await r.conversaciones(suya), await r.mensajes(suya)], estaba, conexion);
    }
  });

  test(`${red}: nada mueve la fecha de una cuenta suelta`, async () => {
    const suya = await r.conCuenta(red);
    const persona = idDeMeta();
    await r.pasos.servidor("anotar_usuario_de_llave", { p_llave_id: suya.llave, p_usuario_meta_id: persona });
    await r.soltarHace(suya, 20);
    const desde = (await canalDe(suya))!.conexion_at;
    assert.equal(await r.soltar(suya), true, "soltarla otra vez");
    assert.equal(await r.pasos.anotar(suya.llave, "bien"), false, "lo que Meta conteste tarde de su llave");
    await r.pasos.vencer();
    await r.pasos.servidor("quitar_permiso_de_meta", { p_usuario_meta_id: persona, p_firmada_at: new Date().toISOString() });
    for (const enPausa of [true, false]) await pausar(suya, enPausa);
    await r.limpiar();
    assert.deepEqual([(await canalDe(suya))!.conexion_at, (await canalDe(suya))!.conexion], [desde, "desconectada"]);
  });

  test(`${red}: una conversacion vacia dura 8 dias, tambien si la cuenta la conecto el equipo; si volvio a escribir, se queda`, async () => {
    for (const suya of [await r.conCuenta(red), await r.delEquipo(red)]) {
      const personas = [0, 1, 2].map((i) => `${CLIENTA[red].slice(0, -1)}${i}`);
      for (const de of personas) await r.pasa(suya, { que: "escribe", de, cuando: hace(HORA) });
      const ids = (await r.conversaciones(suya)).map(({ id }) => id as string);
      for (const id of ids) await r.borrarConversacion(suya, id);
      await r.pasa(suya, { que: "escribe", de: personas[2], dice: "Volvi" });
      for (const [i, dias] of [7, 9, 9].entries()) {
        await r.filas(`update ${tabla(red, "conversaciones")} set borrada_hasta = now() - make_interval(days => $2) where id = $1`, [ids[i], dias]);
      }
      await r.limpiar();
      assert.deepEqual((await r.conversaciones(suya)).map(({ id }) => id).sort(), [ids[0], ids[2]].sort());
      assert.deepEqual(await textos(suya), ["Volvi"]);
    }
  });
}

/** Como esta su cuenta y con que nombre. Nada, si ya no esta. */
async function comoQuedo(suya: Suya): Promise<unknown[] | undefined> {
  const canal = await canalDe(suya);
  return canal && [canal.estado, canal.conexion, canal.conexion_at, canal[suya.red === "whatsapp" ? "numero_mostrado" : "nombre_mostrado"]];
}

for (const red of LAS_TRES) {
  test(`${red}: la que el equipo puso en pausa se vacia pero se queda: al volver a conectarla sigue en pausa`, async () => {
    for (const como of ["a los 30 dias", "lo pide en Meta"]) {
      const suya = await r.conCuenta(red);
      const [persona, dijo] = [idDeMeta(), unico("Vivo en")];
      await r.deQuien(suya, persona);
      for (const de of [CLIENTA[red], otraPersona(red)]) await r.pasa(suya, { que: "escribe", de, dice: dijo, nombre: dijo });
      await pausar(suya, true);
      const codigo = como === "lo pide en Meta" ? await r.pideElBorrado(persona) : null;
      if (!codigo) await r.soltarHace(suya, 31);
      // De a una por tanda: mientras le quede algo no se da por vacia.
      await r.limpiar(1);
      assert.equal((await r.conversaciones(suya)).length, 1, como);
      assert.notEqual((await canalDe(suya))!.conexion_at, null, como);
      for (let i = 0; i < 2; i++) await r.limpiar(1);
      assert.deepEqual(await comoQuedo(suya), ["pausado", "desconectada", null, null], como);
      assert.deepEqual([await r.conversaciones(suya), await r.dondeDice(dijo)], [[], []], como);
      if (codigo) assert.deepEqual([await r.terminada(codigo), await r.dondeDice(persona)], [true, []]);

      // Ya vacia no se vuelve a tocar, y sigue siendo de su tienda.
      const estaba = await canalDe(suya);
      await r.limpiar();
      assert.deepEqual(await canalDe(suya), estaba, como);
      await rechaza(r.pasos.conectar(await nuevaTienda(db), red, suya.cuenta), "23505", TEXTOS.deOtraTienda);
      assert.equal((await r.pasos.conectar(suya.tienda, red, suya.cuenta)).canal, suya.canal);
      const [estado, conexion, , nombre] = (await comoQuedo(suya))!;
      assert.deepEqual([estado, conexion, nombre], ["pausado", "conectando", suya.cuenta.nombre], como);
    }
  });

  test(`${red}: la que se vacio en pausa se va en cuanto el equipo le quita la pausa, o si la quita de su panel`, async () => {
    for (const como of ["le quita la pausa", "la quita del panel"]) {
      const suya = await r.conCuenta(red);
      await pausar(suya, true);
      await r.soltarHace(suya, 31);
      await r.limpiar();
      assert.deepEqual(await comoQuedo(suya), ["pausado", "desconectada", null, null], como);
      if (como === "le quita la pausa") {
        await pausar(suya, false);
        await r.limpiar();
      } else {
        await r.quitaElEquipo(suya);
      }
      assert.equal(await comoQuedo(suya), undefined, como);
      assert.ok(await r.pasos.conectar(await nuevaTienda(db), red, suya.cuenta), "queda libre");
    }
  });
}

test("la limpieza no toca lo que conecto el equipo, diga lo que diga su conexion", async () => {
  const suyas = await Promise.all(LAS_TRES.map((red) => r.delEquipo(red)));
  for (const suya of suyas) {
    await r.pasa(suya, { que: "escribe", cuando: hace(100 * DIA) });
    await r.filas(`update ${tabla(suya.red, "canales")} set conexion = 'desconectada', conexion_at = now() - interval '90 days' where id = $1`, [suya.canal]);
  }
  // Ni sin fecha.
  await r.filas(`update ${tabla(suyas[0]!.red, "canales")} set conexion_at = null where id = $1`, [suyas[0]!.canal]);
  const estaban = async () => Promise.all(suyas.map(async (suya) => [await canalDe(suya), await r.conversaciones(suya), await r.mensajes(suya)]));
  const todo = await estaban();
  await r.limpiar();
  assert.deepEqual(await estaban(), todo);
});

test("se van los intentos y las llaves tiradas de hace mas de 30 dias; la ultima de una cuenta se queda, dice de quien es", async () => {
  const suya = await r.conCuenta("instagram");
  const primera = suya.llave;
  const { llave: segunda, viaje } = await r.pasos.conectar(suya.tienda, "instagram", suya.cuenta);
  const deNadie = (await r.pasos.hastaConfirmar(suya.tienda, "messenger", [r.otraCuenta("messenger")])).viaje;
  await r.pasos.cancelar(deNadie.navegador);
  const hayLlave = async (id: string) => (await r.filas("select 1 from redes_privadas.llaves where id = $1", [id])).length === 1;
  const [{ id: cancelada }] = await r.filas<{ id: string }>("select id from redes_privadas.llaves where intento_id = $1", [deNadie.intento]) as [{ id: string }];
  const quedan = async () => ({
    llaves: await Promise.all([primera, segunda.id, cancelada].map(hayLlave)),
    intentos: (await r.filas("select 1 from redes_privadas.intentos where id = any($1)", [[viaje.intento, deNadie.intento]])).length,
  });
  const deHace = async (dias: number) => {
    await r.filas("update redes_privadas.llaves set updated_at = now() - make_interval(days => $2) where id = any($1)", [[primera, segunda.id, cancelada], dias]);
    await r.filas("update redes_privadas.intentos set created_at = now() - make_interval(days => $2) where id = any($1)", [[viaje.intento, deNadie.intento], dias]);
  };
  await deHace(29);
  await r.limpiar();
  assert.deepEqual(await quedan(), { llaves: [true, true, true], intentos: 2 });
  await deHace(31);
  await r.limpiar();
  assert.deepEqual(await quedan(), { llaves: [false, true, false], intentos: 0 });
  assert.ok(await r.pasos.leer("instagram", suya.canal, suya.tienda), "la que esta en uso sigue sirviendo");

  await r.soltar(suya);
  await deHace(31);
  await r.limpiar();
  assert.equal(await hayLlave(segunda.id), true, "con ella se encuentra la cuenta de quien pida el borrado");
});

// --- Quien pide en Meta que se borre lo suyo ---

test("una solicitud de «borra mis datos» borra lo de sus cuentas y termina sin decir de quien era", async () => {
  const [persona, otra] = [idDeMeta(), idDeMeta()];
  const suyas = [await r.conCuenta("instagram"), await r.conCuenta("messenger"), await r.conCuenta("whatsapp")];
  const [deOtra, delEquipoEnLaMisma] = [await r.conCuenta("messenger", { tienda: suyas[0]!.tienda }), await r.delEquipo("whatsapp", suyas[0]!.tienda)];
  const dijo = unico("Vivo en");
  for (const suya of suyas) await r.deQuien(suya, persona);
  await r.deQuien(deOtra, otra);
  for (const suya of suyas) await r.pasa(suya, { que: "escribe", dice: dijo, nombre: dijo });
  for (const ajena of [deOtra, delEquipoEnLaMisma]) await r.pasa(ajena, { que: "escribe", dice: "De alguien mas" });

  const codigo = await r.pideElBorrado(persona);
  assert.equal(await r.terminada(codigo), false);
  await r.limpiar();
  assert.equal(await r.terminada(codigo), true);
  for (const algo of [persona, dijo, ...suyas.flatMap(({ canal, llave }) => [canal, llave])]) assert.deepEqual(await r.dondeDice(algo), [], algo);
  assert.deepEqual([await textos(deOtra), await textos(delEquipoEnLaMisma)], [["De alguien mas"], ["De alguien mas"]]);
  assert.equal((await canalDe(deOtra))!.conexion, "conectando");
  // Terminada se queda como esta: lo que conecte despues no es de esa solicitud.
  await r.limpiar();
  assert.equal(await r.terminada(codigo), true);
});

test("la de quien no se encontro sigue abierta; cuando el equipo anota cual era su cuenta y la repite, esa noche se borra", async () => {
  const [persona, dijo] = [idDeMeta(), unico("Vivo en")];
  const suya = await r.conCuenta("instagram");
  await r.pasa(suya, { que: "escribe", dice: dijo });
  const codigo = await r.pideElBorrado(persona);
  await r.limpiar();
  assert.equal(await r.terminada(codigo), false);
  assert.deepEqual(await textos(suya), [dijo]);
  // Como dice la guia: con el numero que guarda la solicitud.
  await r.filas("select public.anotar_usuario_de_llave($1, usuario_meta_id) from redes_privadas.solicitudes_de_borrado where codigo = $2", [suya.llave, codigo]);
  await r.filas("select public.pedir_borrado_de_meta(usuario_meta_id, now()) from redes_privadas.solicitudes_de_borrado where codigo = $1", [codigo]);
  await r.limpiar();
  assert.equal(await r.terminada(codigo), true);
  for (const algo of [persona, dijo, suya.canal]) assert.deepEqual(await r.dondeDice(algo), [], algo);
});

for (const red of LAS_TRES) {
  test(`${red}: si la volvieron a conectar despues de pedirlo, se va lo que habia hasta que se desconecto, y lo nuevo se queda`, async () => {
    const [persona, dijo] = [idDeMeta(), unico("Vivo en")];
    const suya = await r.conCuenta(red);
    await r.deQuien(suya, persona);
    await r.pasa(suya, { que: "escribe", dice: dijo, cuando: hace(3 * HORA), nombre: dijo });
    // Este entro despues de que lo pidio, mientras el aviso de Meta llegaba.
    await r.pasa(suya, { que: "escribe", dice: dijo, cuando: hace(100 * MINUTO), de: otraPersona(red), nombre: dijo });
    const codigo = await r.pideElBorrado(persona, hace(2 * HORA));
    const { llave } = await r.pasos.conectar(suya.tienda, red, suya.cuenta);
    // Se desconecto hace hora y media, y hace una la volvieron a conectar.
    await r.filas("update redes_privadas.solicitudes_de_borrado set cortada_at = now() - interval '90 minutes' where codigo = $1", [codigo]);
    await r.filas("update redes_privadas.llaves set created_at = now() - interval '1 hour' where id = $1", [llave.id]);
    await r.filas(`update ${tabla(red, "canales")} set conectada_at = now() - interval '1 hour' where id = $1`, [suya.canal]);
    await r.pasa(suya, { que: "escribe", dice: "De ahora", cuando: hace(MINUTO), nombre: "Lupe" });

    await r.limpiar();
    assert.equal(await r.terminada(codigo), true);
    for (const algo of [persona, dijo, suya.llave]) assert.deepEqual(await r.dondeDice(algo), [], algo);
    assert.deepEqual(await textos(suya), ["De ahora"]);
    const [abierta] = (await r.conversaciones(suya)).filter(({ ultimo_mensaje_at }) => ultimo_mensaje_at !== null);
    assert.deepEqual([abierta!.ultimo_mensaje_texto, abierta!.no_leidos], ["De ahora", 1]);
    assert.deepEqual((await r.conversaciones(suya)).filter(({ ultimo_mensaje_at }) => ultimo_mensaje_at === null).map(loQueDice), [VACIA]);
    assert.ok(await r.pasos.leer(red, suya.canal, suya.tienda), "con su llave nueva");
    assert.equal((await r.filas("select 1 from redes_privadas.llaves where id = $1", [llave.id])).length, 1);
  });

  test(`${red}: lo que ya era de quien la conecto despues se queda, aunque el aviso llegue tarde o las horas de las llaves digan otra cosa`, async () => {
    const [ana, dijo, deBeto] = [idDeMeta(), unico("Vivo en"), "Con la llave de Beto"];
    for (const cuando of ["despues de pedirlo", "antes de pedirlo"]) {
      for (const como of ["conectada", "conectada cuando ya estaba suelta", "por reconectar", "desconectada"]) {
        const suya = await r.conCuenta(red);
        await r.deQuien(suya, ana);
        await r.pasa(suya, { que: "escribe", dice: dijo, cuando: hace(90 * MINUTO), nombre: dijo });
        if (como === "conectada cuando ya estaba suelta") await r.soltar(suya);
        const { llave } = await r.pasos.conectar(suya.tienda, red, suya.cuenta);
        await r.deQuien({ ...suya, llave: llave.id }, idDeMeta());
        await r.filas("update redes_privadas.llaves set created_at = now() - interval '1 hour' where id = $1", [llave.id]);
        await r.filas(`update ${tabla(red, "canales")} set conectada_at = now() - interval '1 hour' where id = $1`, [suya.canal]);
        await r.pasa(suya, { que: "escribe", dice: deBeto, cuando: hace(MINUTO), de: otraPersona(red) });
        if (como === "por reconectar") await r.pasos.anotar(llave.id, "reconectar");
        if (como === "desconectada") await r.soltar(suya);
        // Dos a la vez pueden dejar al final la hora de la que se cambio, o se solto.
        await r.filas("update redes_privadas.llaves set updated_at = now() + interval '1 second' where id = $1", [suya.llave]);

        const codigo = await r.pideElBorrado(ana, hace(cuando === "despues de pedirlo" ? 2 * HORA : 0));
        await r.limpiar();
        assert.equal(await r.terminada(codigo), true);
        assert.deepEqual(await textos(suya), cuando === "despues de pedirlo" ? [deBeto] : [dijo, deBeto], `${cuando}, ${como}`);
      }
    }
  });
}

test("va por tandas: lo que no cabe en una sigue en la siguiente, y la solicitud termina hasta el final", async () => {
  const persona = idDeMeta();
  const [suya, vencida] = [await r.conCuenta("messenger"), await r.conCuenta("whatsapp")];
  await r.deQuien(suya, persona);
  for (const cuenta of [suya, vencida]) {
    for (const i of [1, 2, 3]) await r.pasa(cuenta, { que: "escribe", de: `${CLIENTA[cuenta.red].slice(0, -1)}${i}` });
  }
  await r.soltarHace(vencida, 31);
  const codigo = await r.pideElBorrado(persona);
  const quedan = async () => [await r.terminada(codigo), (await r.mensajes(suya)).length, (await r.mensajes(vencida)).length, Boolean(await canalDe(vencida))];
  const pasos = [];
  for (let i = 0; i < 4; i++) {
    await r.limpiar(2);
    pasos.push(await quedan());
  }
  assert.deepEqual(pasos.map(([, deElla, sueltas]) => (deElla as number) + (sueltas as number)), [4, 2, 0, 0]);
  assert.deepEqual(pasos.at(-1), [true, 0, 0, false]);
  assert.deepEqual(pasos[0], [false, 1, 3, true], "primero lo que alguien pidio");
});

// --- Si la limpieza falla, alguien se entera: lo que pregunta scripts/check-limpieza-de-redes.mjs ---

/** Lo que diria la alarma ahora mismo. */
const avisa = (una: Conversaciones = r) => revisarLimpieza((sql) => una.filas(sql));

test("la alarma dice si la limpieza fallo, si dejo de correr o si alguien la quito de pg_cron", async () => {
  const corrio = (status: string) =>
    r.filas("insert into cron.job_run_details (jobid, status, start_time) select jobid, $2, now() from cron.job where jobname = $1", [TAREA, status]);
  const pasan = (horas: number) => r.filas("update cron.job_run_details set start_time = start_time - make_interval(hours => $1)", [horas]);

  assert.equal(await avisa(antes), null, "sin la migracion no hay nada que mirar");
  assert.deepEqual(await avisa(), [], "recien aplicada, todavia no le toca");
  await corrio("succeeded");
  await pasan(47);
  assert.deepEqual(await avisa(), []);
  await pasan(2);
  assert.deepEqual(await avisa(), [MOTIVOS.parada]);
  await corrio("failed");
  assert.deepEqual(await avisa(), [MOTIVOS.fallo]);
  await corrio("running");
  assert.deepEqual(await avisa(), [MOTIVOS.fallo], "la que va a medias no dice que ya se arreglo");
  await corrio("succeeded");
  assert.deepEqual(await avisa(), []);

  // La de otra tarea no cuenta.
  await r.filas("select cron.schedule('otra', '* * * * *', 'select 1')");
  await r.filas("insert into cron.job_run_details (jobid, status, start_time) select jobid, 'failed', now() from cron.job where jobname = 'otra'");
  assert.deepEqual(await avisa(), []);
  await r.filas("select cron.unschedule('otra')");

  await db.exec("begin");
  await r.filas("select cron.unschedule($1)", [TAREA]);
  assert.deepEqual(await avisa(), [MOTIVOS.sinTarea]);
  await db.exec("rollback");
  assert.deepEqual(await avisa(), []);
});

test("la alarma dice si una solicitud lleva dos dias esperando a la limpieza; la que espera al equipo, no", async () => {
  const persona = idDeMeta();
  const suya = await r.conCuenta("instagram");
  const codigo = await r.pideElBorrado(persona, hace(10 * DIA));
  const pasan = (horas: number) => r.filas(
    `update redes_privadas.solicitudes_de_borrado set recibida_at = recibida_at - make_interval(hours => $2), cortada_at = cortada_at - make_interval(hours => $2)
      where codigo = $1`, [codigo, horas]);
  // Nadie sabia que la cuenta era suya: la busca el equipo, tarde lo que tarde. Cuando repite la solicitud, le toca a la limpieza.
  await pasan(240);
  assert.deepEqual(await avisa(), []);
  await r.deQuien(suya, persona);
  await r.pideElBorrado(persona);
  assert.deepEqual(await avisa(), []);
  await pasan(47);
  assert.deepEqual(await avisa(), []);
  await pasan(2);
  assert.deepEqual(await avisa(), [MOTIVOS.atrasada]);
  await r.limpiar();
  assert.equal(await r.terminada(codigo), true);
  assert.deepEqual(await avisa(), []);
});

// --- El panel del equipo ---

test("el equipo quita lo que conecto el equipo y lo que su tienda ya desconecto; lo que una tienda tiene conectado, no", async () => {
  for (const red of LAS_TRES) {
    const [suya, nuestra] = [await r.conCuenta(red), await r.delEquipo(red)];
    for (const una of [suya, nuestra]) await r.pasa(una, { que: "escribe" });
    // Aunque no este sirviendo: mientras no la suelte, es suya.
    for (const conexion of ["conectando", "bien", "reconectar", "falta_permiso", "mensajes_apagados"]) {
      await r.filas(`update ${tabla(red, "canales")} set conexion = $2 where id = $1`, [suya.canal, conexion]);
      await rechaza(r.quitaElEquipo(suya), "22023", LA_CONECTO_SU_TIENDA[red]);
    }
    assert.equal((await r.mensajes(suya)).length, 1);

    await r.soltar(suya);
    for (const una of [suya, nuestra]) {
      const nadieMas = llamar(db, "authenticated", una.tienda, `eliminar_canal_${red === "whatsapp" ? red : "meta"}`, { p_canal_id: una.canal });
      await rechaza(nadieMas, "42501");
      assert.deepEqual(await r.quitaElEquipo(una), red === "whatsapp" ? true : { pagina_id: una.cuenta.pagina_id, quedan: false });
      assert.deepEqual([await canalDe(una), await r.mensajes(una)], [undefined, []]);
      assert.equal(await r.quitaElEquipo(una), red === "whatsapp" ? false : null, "ya no esta");
      const anotado = await r.filas("select actor_id, action, metadata from public.audit_log where target_id = $1 order by created_at desc limit 1", [una.canal]);
      assert.deepEqual(anotado, [red === "whatsapp"
        ? { actor_id: ADMIN, action: "disconnect_whatsapp_channel", metadata: { userId: una.tienda } }
        : { actor_id: ADMIN, action: "disconnect_meta_channel", metadata: { userId: una.tienda, plataforma: red } }]);
    }
  }
});

// --- Que cambia en la base ---

const NUEVAS = [
  "public.borrar_conversacion_de_red(text,uuid,timestamp with time zone)", "public.borrar_mensaje_de_red(text,uuid)", "public.quitar_mi_red(text,uuid)",
];
const PRIVADAS = [
  "redes_privadas.limpiar_mis_redes(integer)", "redes_privadas.quitar_canal(text,uuid,integer)", "redes_privadas.vaciar_avisos(uuid,timestamptz,text[])",
  "redes_privadas.vaciar_conversacion(text,uuid,timestamptz)",
];
const CAMBIAN = [
  "public.delete_user_data(uuid)", "public.desconectar_mi_red(text,uuid)", "public.eliminar_canal_meta(uuid)", "public.eliminar_canal_whatsapp(uuid)",
  "public.guardar_perfil_conversacion_meta(uuid,text,text)",
  "public.ingerir_webhook_whatsapp(text,text)", "public.meta_anotar_saliente(uuid,text,text,text,timestamp with time zone)", "public.meta_ingerir_evento(text,text,jsonb)",
  "public.terminar_conexion_de_red(uuid,text,text)", "public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)", "public.whatsapp_unir_conversaciones(uuid,uuid)",
];
const COLUMNAS = ["canales_whatsapp conectada_at", "conversaciones_meta borrada_hasta", "conversaciones_whatsapp borrada_hasta"];
type Foto = Awaited<ReturnType<typeof foto>>;
const sinCuerpos = ({ funciones, ...resto }: Foto) => ({ ...resto, funciones: funciones.map(({ cuerpo: _, ...ficha }) => ficha) });
const cuerpos = ({ funciones }: Foto) => new Map(funciones.map(({ firma, cuerpo }) => [firma, cuerpo]));

// Desde aqui se mira solo lo de esta migracion: se quitan las que vinieron despues.
test("las que le siguen se revierten primero", async () => {
  for (const reversion of [...ENCIMA.values()].reverse()) {
    await rechaza(revertir(db, REVERSION_DE_BORRAR), "P0001");
    await revertir(db, reversion);
  }
});

test("cambia once funciones por dentro y agrega tres; las columnas, y nada mas", async () => {
  const [de, a] = [await foto(deAntes), await foto(db)];
  const [viejos, nuevos] = [cuerpos(de), cuerpos(a)];
  assert.deepEqual([...nuevos.keys()].filter((firma) => !viejos.has(firma)).sort(), NUEVAS);
  assert.deepEqual([...viejos].filter(([firma, cuerpo]) => nuevos.get(firma) !== cuerpo).map(([firma]) => firma).sort(), CAMBIAN);
  const nueva = (linea: string) => COLUMNAS.some((columna) => linea.startsWith(`public ${columna} `));
  assert.equal(a.columnas.filter(nueva).length, COLUMNAS.length);
  assert.deepEqual(sinCuerpos({
    ...a,
    funciones: a.funciones.filter(({ firma }) => !NUEVAS.includes(firma)),
    columnas: a.columnas.filter((linea) => !nueva(linea)),
    tareas: a.tareas.filter((linea) => !linea.startsWith(TAREA)),
    ledger: a.ledger.filter((version) => version !== "20261231001100"),
  }), sinCuerpos(de));
  assert.deepEqual(a.tareas.filter((linea) => linea.startsWith(TAREA)), [`${TAREA} | */5 9 * * * | SELECT redes_privadas.limpiar_mis_redes()`]);
});

test("las nuevas las llama la tienda; las privadas, nadie", async () => {
  const puede = async (funcion: string) =>
    (await r.filas<{ rol: string }>("select rol from unnest($2::text[]) rol where has_function_privilege(rol, $1, 'EXECUTE')", [funcion, [...PAPELES]])).map(({ rol }) => rol);
  for (const funcion of NUEVAS) assert.deepEqual(await puede(funcion), ["authenticated"], funcion);
  for (const funcion of PRIVADAS) assert.deepEqual(await puede(funcion), [], funcion);
});

test("fuera de los cuerpos de las funciones no hay ninguna orden de borrar", async () => {
  const sql = (await leerDelRepo(BORRAR)).replace(/--.*$/gm, "").replace(/AS \$\$[\s\S]*?\n\$\$;/g, "");
  assert.doesNotMatch(sql, /\b(delete|drop|truncate)\b/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.quitar_mi_red/);
});

const LAS_DOS_BANDEJAS = LAS_TRES.slice(0, 2).flatMap((red) => (["canales", "conversaciones", "mensajes"] as const).map((que) => tabla(red, que)));

test("se puede aplicar otra vez, ya con cuentas y conversaciones borradas", async () => {
  const contenido = async () => Promise.all(LAS_DOS_BANDEJAS.map((una) => r.filas(`select * from ${una} order by id`)));
  const [como, todo] = [await foto(db), await contenido()];
  await aplicar(db, BORRAR);
  assert.deepEqual([await foto(db), await contenido()], [como, todo]);
});

// Desde aqui se tocan las dos bases: van al final.

test("si alguna de las once no es la que se reviso, o falta algo de lo que parte, no se aplica nada", async () => {
  const definicion = async (funcion: string) =>
    (await deAntes.query<{ def: string }>("select pg_get_functiondef($1::regprocedure) as def", [funcion])).rows[0]!.def;
  const como = await foto(deAntes);
  for (const funcion of CAMBIAN) {
    const original = await definicion(funcion);
    await deAntes.exec(original.replace(/\nBEGIN\n/, "\nBEGIN\n  -- otra cosa\n"));
    assert.notDeepEqual(await foto(deAntes), como, funcion);
    await rechaza(aplicar(deAntes, BORRAR), "P0001", /no es (el|la) revisad[oa]/);
    await deAntes.exec(original);
    assert.deepEqual(await foto(deAntes), como, funcion);
  }
  await deAntes.exec("alter table redes_privadas.solicitudes_de_borrado rename to otra");
  await rechaza(aplicar(deAntes, BORRAR), "P0001", /20261229000300/);
  await deAntes.exec("alter table redes_privadas.otra rename to solicitudes_de_borrado");
  // Ni con la primera version de esa: sin cortada_at no se sabe hasta donde borrar.
  await deAntes.exec("alter table redes_privadas.solicitudes_de_borrado rename column cortada_at to otra");
  await rechaza(aplicar(deAntes, BORRAR), "P0001", /20261229000300/);
  await deAntes.exec("alter table redes_privadas.solicitudes_de_borrado rename column otra to cortada_at");
  await deAntes.exec("alter schema cron rename to sin_cron");
  await rechaza(aplicar(deAntes, BORRAR), "P0001", /pg_cron/);
  await deAntes.exec("alter schema sin_cron rename to cron");
  assert.deepEqual(await foto(deAntes), como);
});

test("la reversion devuelve las once y quita lo demas, se puede repetir, y la migracion vuelve a entrar", async () => {
  const [como, original] = [await foto(db), await foto(deAntes)];
  const suya = await r.conCuenta("messenger");
  await r.pasa(suya, { que: "escribe" });
  await r.borrarConversacion(suya, (await r.laConversacion(suya)).id);
  await r.pasa(suya, { que: "escribe", de: otraPersona("messenger"), dice: "Sigo aqui" });
  await r.pasa(suya, { que: "retira", de: `${CLIENTA.messenger.slice(0, -1)}3` });
  assert.equal((await r.conversaciones(suya)).length, 3);
  for (let vez = 0; vez < 2; vez++) {
    await revertir(db, REVERSION_DE_BORRAR);
    const quedo = await foto(db);
    assert.deepEqual({ ...quedo, columnas: [] }, { ...original, columnas: [] });
    assert.deepEqual(quedo.columnas, como.columnas, "las columnas se quedan");
  }
  // La web de antes ensenaria una vacia: se quitan. Lo demas sigue.
  assert.deepEqual((await r.conversaciones(suya)).map(({ ultimo_mensaje_texto }) => ultimo_mensaje_texto), ["Sigo aqui"]);
  await aplicar(db, BORRAR);
  assert.deepEqual(await foto(db), como);
});

test("las reversiones de lo que esta debajo esperan a la de esta", async () => {
  await rechaza(revertir(db, REVERSION_DE_AVISOS), "P0001", /20261231001100/);
  await rechaza(revertir(db, REVERSION_DE_AL_DIA), "P0001", /ingerir_webhook_whatsapp/);
  await revertir(db, REVERSION_DE_BORRAR);
  assert.equal(await avisa(), null, "revertida, la alarma no tiene nada que mirar");
  await r.filas("update redes_privadas.solicitudes_de_borrado set terminada_at = now(), usuario_meta_id = null where terminada_at is null");
  await revertir(db, REVERSION_DE_AVISOS);
  assert.equal((await r.filas("select 1 from cron.job where jobname = $1", [TAREA])).length, 0);
});
