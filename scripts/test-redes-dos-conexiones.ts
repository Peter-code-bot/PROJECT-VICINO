// Las conexiones de «Mis redes», con las funciones de hoy, cuando dos cosas pasan a la vez: abrir, confirmar, cancelar, desconectar,
// revisar, vencer, borrar y lo que Meta avisa. La primera hace lo suyo y todavia no guarda; la segunda tiene que esperarla y decidir
// con lo que quedo.
//
// Corre en un PostgreSQL de verdad. Con un servidor encendido, una base vacia y las variables PG* puestas:
//   pnpm exec tsx scripts/test-redes-dos-conexiones.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Conexion, correrGuion } from "./lib/conexion-psql";
import { conversacionesEn, nuevoId, tabla, type Suya } from "./lib/conversaciones-de-redes";
import {
  LO_QUE_BORRA_LA_BAJA, TEXTOS, avisoDeCuentaDeWhatsApp, cargarCofre, idDeMeta, lasQueSiguen, leerMigracion, llamar, nuevaLlave, nuevaTienda,
  pagina, pasosDeLaBase, pasosEn, rechaza, telefono, type Cofre, type Cuenta, type Fila, type Red,
} from "./lib/pglite-redes";

type Pasos = ReturnType<typeof pasosEn>;
type Conversaciones = ReturnType<typeof conversacionesEn>;

let cofre: Cofre;
let vigia: Conexion;
let una: Conexion;
let otra: Conexion;
let r: Pasos;
const SECRETO = nuevaLlave();

before(async () => {
  const migraciones = await Promise.all(lasQueSiguen().map(leerMigracion));
  correrGuion([...(await pasosDeLaBase()), LO_QUE_BORRA_LA_BAJA, ...migraciones].join("\n"));
  cofre = await cargarCofre();
  [vigia, una, otra] = [new Conexion("vigia"), new Conexion("una"), new Conexion("otra")];
  r = pasosEn(vigia, cofre);
  await vigia.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1), ('whatsapp_app_secret', $1)", [SECRETO]);
});
after(() => [vigia, una, otra].forEach((conexion) => conexion?.cerrar()));

/** Devuelve lo que contesto la primera y la promesa de la segunda, que ya puede seguir. */
async function aLaVez<A, B>(primera: (r: Pasos) => Promise<A>, segunda: (r: Pasos) => Promise<B>): Promise<[A, Promise<B>]> {
  const { lista, soltar } = una.detener();
  const hecha = primera(pasosEn(una, cofre));
  await Promise.race([lista, hecha]);
  const despues = segunda(pasosEn(otra, cofre));
  despues.catch(() => {}); // Cada prueba revisa como termina: aqui solo se evita que cuente como un fallo suelto.
  await otra.esperaAOtra(vigia);
  soltar();
  return [await hecha, despues];
}

/** Las cuentas de una tienda, como van y cual es su llave en uso. */
const quedo = async (tienda: string) => (await vigia.query(`
  select c.cuenta, c.conexion, l.id as llave
    from (select id, negocio_id, cuenta_id as cuenta, conexion from public.canales_meta
          union all select id, negocio_id, phone_number_id, conexion from public.canales_whatsapp) c
    left join redes_privadas.llaves l on l.estado = 'activa' and c.id = coalesce(l.canal_meta_id, l.canal_whatsapp_id)
   where c.negocio_id = $1`, [tienda])).rows;
const llave = async (id: string) =>
  (await vigia.query("select estado, retirada_por, llave_cifrada from redes_privadas.llaves where id = $1", [id])).rows[0];
const CANCELADA = { estado: "retirada", retirada_por: "cancelada", llave_cifrada: null };

/** Una cuenta de cada tipo: WhatsApp y las de Meta se guardan por caminos distintos. */
const POR_RED: ReadonlyArray<[red: Red, cuenta: () => Cuenta]> = [["whatsapp", telefono], ["messenger", pagina]];

test("un boleto lo abre un solo navegador, y su vuelta entra una sola vez", async () => {
  const viaje = await r.empezar(await nuevaTienda(vigia), "messenger");
  const [abierto, segundo] = await aLaVez((r) => r.abrir(viaje), (r) => r.abrir({ ...viaje, navegador: cofre.generarPase() }));
  assert.ok(abierto);
  assert.equal(await segundo, null);
  const [vuelta, repetida] = await aLaVez((r) => r.volver(viaje), (r) => r.volver(viaje));
  assert.equal(vuelta?.intento_id, viaje.intento);
  assert.equal(await repetida, null);
});

test("quince viajes pedidos a la vez: empiezan diez", async () => {
  const tienda = await nuevaTienda(vigia);
  const conexiones = Array.from({ length: 15 }, (_, i) => new Conexion(`viaje-${i}`));
  const viajes = await Promise.allSettled(conexiones.map((conexion) => pasosEn(conexion, cofre).empezar(tienda, "messenger")));
  conexiones.forEach((conexion) => conexion.cerrar());
  const rechazados = viajes.filter((viaje) => viaje.status === "rejected").map(({ reason }) => (reason as Error).message);
  assert.deepEqual(rechazados, Array.from({ length: 5 }, () => TEXTOS.muchosIntentos));
});

test("el mismo comprobante confirmado dos veces conecta una sola cuenta", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a, b] = [await nuevaTienda(vigia), cuenta(), cuenta()];
    const { viaje, llave: suya } = await r.hastaConfirmar(tienda, red, [a, b]);
    const [, segunda] = await aLaVez((r) => r.terminar(viaje, a.cuenta_id), (r) => r.terminar(viaje, b.cuenta_id));
    await rechaza(segunda, "55000", TEXTOS.yaNoVale);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
  }
});

test("dos cuentas de la misma red para una tienda: entra la primera, y a la segunda se le dice por que no", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a, b] = [await nuevaTienda(vigia), cuenta(), cuenta()];
    const { viaje: primero, llave: suya } = await r.hastaConfirmar(tienda, red, [a]);
    const { viaje: segundo } = await r.hastaConfirmar(tienda, red, [b]);
    const [, segunda] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), (r) => r.terminar(segundo, b.cuenta_id));
    await rechaza(segunda, "23505", red === "whatsapp" ? TEXTOS.yaTienesNumero : TEXTOS.yaTienesCuenta);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
  }
});

test("la misma cuenta para dos tiendas: se queda con la primera", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, vecina, a] = [await nuevaTienda(vigia), await nuevaTienda(vigia), cuenta()];
    const { viaje: primero } = await r.hastaConfirmar(tienda, red, [a]);
    const { viaje: segundo } = await r.hastaConfirmar(vecina, red, [a]);
    const [, segunda] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), (r) => r.terminar(segundo, a.cuenta_id));
    await rechaza(segunda, "23505", TEXTOS.deOtraTienda);
    assert.deepEqual([(await quedo(tienda)).length, (await quedo(vecina)).length], [1, 0]);
  }
});

test("cancelar mientras se guarda la llave no la deja guardada, y a lo cancelado no le entra una", async () => {
  const tienda = await nuevaTienda(vigia);
  const primero = await r.deVuelta(tienda, "messenger");
  const [guardada, cancelado] = await aLaVez((r) => r.guardar(primero, [pagina()]), (r) => r.cancelar(primero.navegador));
  assert.equal(await cancelado, true);
  assert.deepEqual(await llave(guardada.id), CANCELADA);

  const segundo = await r.deVuelta(tienda, "messenger");
  const [cerrado, guardar] = await aLaVez((r) => r.cancelar(segundo.navegador), (r) => r.guardar(segundo, [pagina()]));
  assert.equal(cerrado, true);
  await rechaza(guardar, "55000", TEXTOS.noEsperaLlave);
});

test("entre confirmar y cancelar manda quien llego primero", async () => {
  const [tienda, a] = [await nuevaTienda(vigia), pagina()];
  const { viaje: cancelado, llave: tirada } = await r.hastaConfirmar(tienda, "messenger", [a]);
  const [cerrado, confirmar] = await aLaVez((r) => r.cancelar(cancelado.navegador), (r) => r.terminar(cancelado, a.cuenta_id));
  assert.equal(cerrado, true);
  await rechaza(confirmar, "55000", TEXTOS.yaNoVale);
  assert.deepEqual([await llave(tirada.id), await quedo(tienda)], [CANCELADA, []]);

  const { viaje: confirmado, llave: suya } = await r.hastaConfirmar(tienda, "messenger", [a]);
  const [, cancelar] = await aLaVez((r) => r.terminar(confirmado, a.cuenta_id), (r) => r.cancelar(confirmado.navegador));
  assert.equal(await cancelar, false);
  assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
});

test("entre desconectar y volver a conectar manda la ultima, y la llave en uso va con ella", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a] = [await nuevaTienda(vigia), cuenta()];
    const { canal } = await r.conectar(tienda, red, a);
    const { viaje: primero } = await r.hastaConfirmar(tienda, red, [a]);
    const [, desconectar] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), (r) => r.desconectar(tienda, red, canal));
    assert.equal(await desconectar, true);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "desconectada", llave: null }]);

    const { viaje: segundo, llave: suya } = await r.hastaConfirmar(tienda, red, [a]);
    const [, volver] = await aLaVez((r) => r.desconectar(tienda, red, canal), (r) => r.terminar(segundo, a.cuenta_id));
    assert.equal(await volver, canal);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
  }
});

test("lo que Meta diga de la llave vieja mientras se vuelve a conectar no toca a la nueva", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a] = [await nuevaTienda(vigia), cuenta()];
    const { llave: vieja } = await r.conectar(tienda, red, a);
    const { viaje: primero, llave: nueva } = await r.hastaConfirmar(tienda, red, [a]);
    const [, anotar] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), (r) => r.anotar(vieja.id, "reconectar"));
    assert.equal(await anotar, false);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: nueva.id }]);

    const { viaje: segundo, llave: ultima } = await r.hastaConfirmar(tienda, red, [a]);
    const [anotada, volver] = await aLaVez((r) => r.anotar(nueva.id, "reconectar"), (r) => r.terminar(segundo, a.cuenta_id));
    assert.equal(anotada, true);
    await volver;
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: ultima.id }]);
  }
});

// --- Lo que Meta avisa de quien dio el permiso ---

const AVISAR = ["quitar_permiso_de_meta", "pedir_borrado_de_meta"] as const;
const avisa = <T = number>(r: Pasos, funcion: (typeof AVISAR)[number], persona: string) =>
  r.servidor<T>(funcion, { p_usuario_meta_id: persona, p_firmada_at: new Date().toISOString() });
/** Hasta donde la tienda confirma, con la llave ya anotada a nombre de esa persona. */
async function conSuPermiso(persona: string, tienda: string, red: Red, cuenta: Cuenta) {
  const lista = await r.hastaConfirmar(tienda, red, [cuenta]);
  assert.equal(await r.servidor("anotar_usuario_de_llave", { p_llave_id: lista.llave.id, p_usuario_meta_id: persona }), true);
  return lista;
}

test("quitar el permiso mientras se confirma: la llave no queda en uso, llegue quien llegue primero", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a, ana] = [await nuevaTienda(vigia), cuenta(), idDeMeta()];
    const { viaje: primero } = await conSuPermiso(ana, tienda, red, a);
    const [, quitar] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), (r) => avisa(r, "quitar_permiso_de_meta", ana));
    assert.equal(await quitar, 1);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "reconectar", llave: null }]);

    const { viaje: segundo, llave: tirada } = await conSuPermiso(ana, tienda, red, a);
    const [quitadas, confirmar] = await aLaVez((r) => avisa(r, "quitar_permiso_de_meta", ana), (r) => r.terminar(segundo, a.cuenta_id));
    assert.equal(quitadas, 1);
    await rechaza(confirmar, "55000", TEXTOS.yaNoVale);
    assert.deepEqual(await llave(tirada.id), CANCELADA);
  }
});

test("quien quita el permiso mientras otra persona conecta la misma cuenta no tira la llave de la otra", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a, ana, beto, carla] = [await nuevaTienda(vigia), cuenta(), idDeMeta(), idDeMeta(), idDeMeta()];
    const { viaje: deAna } = await conSuPermiso(ana, tienda, red, a);
    await r.terminar(deAna, a.cuenta_id);
    const { viaje: deBeto, llave: suya } = await conSuPermiso(beto, tienda, red, a);
    const [, quitar] = await aLaVez((r) => r.terminar(deBeto, a.cuenta_id), (r) => avisa(r, "quitar_permiso_de_meta", ana));
    assert.equal(await quitar, 0);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);

    const { viaje: deCarla, llave: ultima } = await conSuPermiso(carla, tienda, red, a);
    const [quitadas, confirmar] = await aLaVez((r) => avisa(r, "quitar_permiso_de_meta", beto), (r) => r.terminar(deCarla, a.cuenta_id));
    assert.equal(quitadas, 1);
    await confirmar;
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: ultima.id }]);
  }
});

test("los dos avisos de Meta a la vez: la cuenta queda desconectada, y repetir el borrado da el mismo codigo", async () => {
  const [quitar, borrar] = AVISAR;
  for (const [red, cuenta] of POR_RED) {
    for (const [uno, otro] of [[quitar, borrar], [borrar, quitar]] as const) {
      const [tienda, a, ana] = [await nuevaTienda(vigia), cuenta(), idDeMeta()];
      const { viaje } = await conSuPermiso(ana, tienda, red, a);
      await r.terminar(viaje, a.cuenta_id);
      const [, segundo] = await aLaVez((r) => avisa(r, uno, ana), (r) => avisa(r, otro, ana));
      await segundo;
      assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "desconectada", llave: null }]);
    }
  }
  const nadie = idDeMeta();
  const [primero, repetido] = await aLaVez((r) => avisa<Fila>(r, borrar, nadie), (r) => avisa<Fila>(r, borrar, nadie));
  assert.deepEqual(await repetido, primero);
});

// --- Borrar ---

async function limpiar(db: Conexion): Promise<void> {
  await db.exec("begin");
  await db.query("select redes_privadas.limpiar_mis_redes()");
  await db.exec("commit");
}

test("entre la limpieza y volver a conectar una cuenta vieja: o sigue la de siempre con todo, o queda una nueva", async () => {
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a] = [await nuevaTienda(vigia), cuenta()];
    const { canal } = await r.conectar(tienda, red, a);
    const soltarHaceUnMes = async () => {
      await r.desconectar(tienda, red, canal);
      await vigia.query(`update ${tabla(red, "canales")} set conexion_at = now() - interval '31 days' where id = $1`, [canal]);
    };
    await soltarHaceUnMes();
    const { viaje: primero, llave: deSiempre } = await r.hastaConfirmar(tienda, red, [a]);
    const [volvio, limpieza] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), () => limpiar(otra));
    await limpieza;
    assert.equal(volvio, canal);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: deSiempre.id }]);

    await soltarHaceUnMes();
    const { viaje: segundo, llave: suya } = await r.hastaConfirmar(tienda, red, [a]);
    const [, volver] = await aLaVez(() => limpiar(una), (r) => r.terminar(segundo, a.cuenta_id));
    assert.notEqual(await volver, canal);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
  }
});

test("si el equipo quita de su panel una ya desconectada justo cuando su tienda la vuelve a conectar, se queda conectada", async () => {
  const elEquipo = conversacionesEn(otra, cofre, SECRETO);
  for (const [red, cuenta] of POR_RED) {
    const [tienda, a] = [await nuevaTienda(vigia), cuenta()];
    const { canal } = await r.conectar(tienda, red, a);
    await r.desconectar(tienda, red, canal);
    const { viaje, llave: suya } = await r.hastaConfirmar(tienda, red, [a]);
    const [volvio, quitar] = await aLaVez((r) => r.terminar(viaje, a.cuenta_id), () => elEquipo.quitaElEquipo({ red, tienda, cuenta: a, canal, llave: suya.id }));
    assert.equal(volvio, canal);
    await rechaza(quitar, "22023", /conectó su tienda: solo ella/);
    assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
  }
});

test("borrar una conversacion mientras su tienda contesta en ella se lleva tambien esa respuesta", async () => {
  const [mira, contesta, borra] = [vigia, una, otra].map((conexion) => conversacionesEn(conexion, cofre, SECRETO)) as [Conversaciones, Conversaciones, Conversaciones];
  for (const [red] of POR_RED) {
    const suya = await mira.conCuenta(red);
    assert.equal(await mira.pasa(suya, { que: "escribe" }), "nuevos");
    const { id } = await mira.laConversacion(suya);
    const [, borrada] = await aLaVez(() => contesta.preparar(suya, id, "Te lo aparto"), () => borra.borrarConversacion(suya, id));
    assert.equal(await borrada, true);
    assert.deepEqual(await mira.mensajes(suya), []);
    assert.equal((await mira.laConversacion(suya)).ultimo_mensaje_at, null);
  }
});

test("un aviso que se esta guardando mientras se quita su numero tambien se vacia, lo quite quien lo quite", async () => {
  const [mira, recibe, quita] = [vigia, una, otra].map((conexion) => conversacionesEn(conexion, cofre, SECRETO)) as [Conversaciones, Conversaciones, Conversaciones];
  const quienes: ReadonlyArray<[quien: string, conecta: () => Promise<Suya>, quitalo: (suya: Suya) => Promise<unknown>]> = [
    ["su tienda", () => mira.conCuenta("whatsapp"), (suya) => quita.quitar(suya)],
    ["el equipo", () => mira.delEquipo("whatsapp"), (suya) => quita.quitaElEquipo(suya)],
    ["la baja de la cuenta", () => mira.conCuenta("whatsapp"), ({ tienda }) => llamar(otra, "service_role", null, "delete_user_data", { target_user_id: tienda })],
  ];
  // El de entregado no trae texto, pero si el celular de la persona. Y no toca la fila del numero: solo lo detiene el candado.
  for (const [quien, conecta, quitalo] of quienes) {
    for (const [que, contado] of [["escribe", "nuevos"], ["entregado", "estados"]] as const) {
      const [suya, de, id] = [await conecta(), `521${idDeMeta().slice(-10)}`, nuevoId()];
      if (que === "entregado") await mira.pasa(suya, { que: "contesta", de, id });
      const [guardado, quitado] = await aLaVez(() => recibe.pasa(suya, { que, de, id }), () => quitalo(suya));
      await quitado;
      assert.equal(guardado, contado, `${quien}: ${que}`);
      assert.deepEqual(await mira.dondeDice(de), [], `${quien}: ${que}`);
    }
  }
});

// --- Lo que se sabe de un numero de WhatsApp ---

/** La tienda quito la conexion desde su telefono hace tantos segundos. */
const quitada = (cuenta: string, hace: number) => avisoDeCuentaDeWhatsApp(
  SECRETO, { event: "PARTNER_REMOVED", waba_info: { waba_id: cuenta } }, { time: Math.floor(Date.now() / 1000) - hace });

test("quitarla desde el telefono mientras se vuelve a conectar: un aviso de antes no tumba a la nueva, y uno de despues si", async () => {
  const [tienda, a] = [await nuevaTienda(vigia), telefono()];
  await r.conectar(tienda, "whatsapp", a);
  const { viaje: primero, llave: nueva } = await r.hastaConfirmar(tienda, "whatsapp", [a]);
  const [, deAntes] = await aLaVez((r) => r.terminar(primero, a.cuenta_id), (r) => r.avisar(quitada(a.waba_id, 3600)));
  await deAntes;
  assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: nueva.id }]);

  const { viaje: segundo, llave: otraMas } = await r.hastaConfirmar(tienda, "whatsapp", [a]);
  const [, volver] = await aLaVez((r) => r.avisar(quitada(a.waba_id, -60)), (r) => r.terminar(segundo, a.cuenta_id));
  await volver;
  assert.deepEqual(await llave(nueva.id), { ...CANCELADA, retirada_por: "revocada" });
  assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: otraMas.id }]);

  const { viaje: tercero } = await r.hastaConfirmar(tienda, "whatsapp", [a]);
  const [, deDespues] = await aLaVez((r) => r.terminar(tercero, a.cuenta_id), (r) => r.avisar(quitada(a.waba_id, -60)));
  await deDespues;
  assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "reconectar", llave: null }]);
});

test("que el numero ya no esta en la nube, dicho con la llave vieja mientras se vuelve a conectar, no marca a la nueva", async () => {
  const [tienda, a] = [await nuevaTienda(vigia), telefono()];
  const { llave: vieja } = await r.conectar(tienda, "whatsapp", a);
  const { viaje } = await r.hastaConfirmar(tienda, "whatsapp", [a]);
  const [, marcar] = await aLaVez((r) => r.terminar(viaje, a.cuenta_id), (r) => r.servidor("anotar_numero_en_la_nube", { p_llave_id: vieja.id, p_sigue: false }));
  assert.equal(await marcar, false);
  assert.deepEqual((await vigia.query("select fuera_de_la_nube_desde as desde from public.canales_whatsapp where phone_number_id = $1", [a.cuenta_id])).rows, [{ desde: null }]);
});

test("el viaje que se confirma justo antes de vencer no lo cierra la limpieza", async () => {
  const [tienda, a] = [await nuevaTienda(vigia), pagina()];
  const { viaje, llave: suya } = await r.hastaConfirmar(tienda, "messenger", [a]);
  // La hora de una transaccion es la de su inicio: vence despues de que esta empezo y antes de que empiece la limpieza.
  await una.exec("begin");
  await vigia.query("update redes_privadas.intentos set vence_at = clock_timestamp() where id = $1", [viaje.intento]);
  await una.query("select public.terminar_conexion_de_red($1, $2, $3)", [tienda, cofre.huellaDePase(viaje.comprobante), a.cuenta_id]);
  const limpieza = pasosEn(otra, cofre).vencer();
  await otra.esperaAOtra(vigia);
  await una.exec("commit");
  await limpieza;
  assert.deepEqual(await quedo(tienda), [{ cuenta: a.cuenta_id, conexion: "conectando", llave: suya.id }]);
});
