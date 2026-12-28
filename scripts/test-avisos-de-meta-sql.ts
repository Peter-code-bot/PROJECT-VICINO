// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261229000300_avisos_de_meta: quien conecto una cuenta le quita el permiso a VICINO en Meta, o pide que se borre lo suyo.
// Sus llaves se tiran y sus cuentas dejan de estar conectadas; las de nadie mas, ni la que dio despues de ese aviso.
//
//   pnpm exec tsx scripts/test-avisos-de-meta-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, AVISOS, MIGRACION, REVERSION, REVERSION_DE_AVISOS, REVERSION_DE_SOLTAR, SOLTAR, TEXTOS, avisoDeMeta, cargarCofre, como,
  crearBaseDeRedes, foto, idDeMeta, lasQueSiguen, llamar, nuevaLlave, nuevaTienda, pagina, pasosEn, rechaza, telefono,
  type Cofre, type Cuenta, type Fila, type Papel, type Red, type Viaje,
} from "./lib/pglite-redes";

const LAS_TRES = ["instagram", "messenger", "whatsapp"] as const;
const SECRETO = nuevaLlave();
const MINUTO = 60_000;
const HORA = 60 * MINUTO;

let cofre: Cofre;
let db: PGlite;
let r: ReturnType<typeof pasosEn>;

async function crear(...migraciones: string[]): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  await base.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1)", [SECRETO]);
  for (const migracion of migraciones) await aplicar(base, migracion);
  return base;
}

before(async () => {
  cofre = await cargarCofre();
  // Con las que siguieron: lo que se prueba son las funciones de hoy.
  db = await crear(MIGRACION, SOLTAR, AVISOS, ...lasQueSiguen(AVISOS));
  r = pasosEn(db, cofre);
});
after(() => db?.close());

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
async function sola<T = Fila>(sql: string, valores: unknown[] = []): Promise<T> {
  const todas = await filas<T>(sql, valores);
  assert.equal(todas.length, 1, `una sola fila: ${sql}`);
  return todas[0]!;
}

// --- Lo que manda Meta ---

/** Quien da el permiso, como lo conoce Meta. */
const nuevaPersona = idDeMeta;
const hora = (ms: number) => new Date(ms).toISOString();
const anotar = (llave: string, persona: string | null, pasos = r) =>
  pasos.servidor<boolean>("anotar_usuario_de_llave", { p_llave_id: llave, p_usuario_meta_id: persona });
/** Cuantas llaves tiro. Null: aqui nadie tenia ese numero. */
const quitaElPermiso = (persona: string, firmado = Date.now()) =>
  r.servidor<number | null>("quitar_permiso_de_meta", { p_usuario_meta_id: persona, p_firmada_at: hora(firmado) });
const solicitar = (persona: string, firmado = Date.now()) =>
  r.servidor<{ codigo: string; encontrada: boolean }>("pedir_borrado_de_meta", { p_usuario_meta_id: persona, p_firmada_at: hora(firmado) });
const pideElBorrado = async (persona: string, firmado?: number) => (await solicitar(persona, firmado)).codigo;
const verSolicitud = (codigo: string | null) => r.servidor<Fila | null>("ver_solicitud_de_borrado", { p_codigo: codigo });

/** Una cuenta conectada con el permiso de esa persona, en el orden de la vuelta: se guarda la llave, se anota de quien es y se confirma. */
async function conectarCon(persona: string | null, tienda: string, red: Red = "messenger", cuenta: Cuenta = red === "whatsapp" ? telefono() : pagina()) {
  const { viaje, llave } = await r.hastaConfirmar(tienda, red, [cuenta]);
  if (persona !== null) assert.equal(await anotar(llave.id, persona), true);
  const canal = await r.terminar(viaje, cuenta.cuenta_id);
  assert.equal(await r.anotar(llave.id, "bien"), true);
  return { red, tienda, cuenta, canal, llave: llave.id };
}
type Conectada = Awaited<ReturnType<typeof conectarCon>>;

let folio = 0;
/** Le escriben a esa cuenta. Contesta en que lo conto la base. */
async function leEscriben({ red, cuenta: { cuenta_id: cuenta } }: Conectada): Promise<string> {
  assert.ok(red !== "whatsapp");
  // Un segundo adelante: es de despues de conectarla, sin depender del milisegundo.
  const cuando = Date.now() + 1000 + ++folio;
  const mensaje = { mid: `mid_prueba_${String(folio).padStart(6, "0")}`, text: "¿Sigue disponible?" };
  const { firma, cuerpo } = avisoDeMeta(SECRETO, red, cuenta, [
    { sender: { id: "900000000000001" }, recipient: { id: cuenta }, timestamp: cuando, message: mensaje },
  ], cuando);
  const [fila] = await como<{ r: Fila }>(db, "anon", null, "select public.ingerir_webhook_meta($1, $2) as r", [firma, cuerpo]);
  return Object.entries(fila!.r).filter(([, cuantos]) => cuantos).map(([que]) => que).join();
}

// --- Como queda ---

const canalDe = ({ red, canal }: Conectada) => sola(`select * from public.canales_${red === "whatsapp" ? "whatsapp" : "meta"} where id = $1`, [canal]);
const llaveDe = (id: string) => sola("select estado, retirada_por, llave_cifrada is null as tirada from redes_privadas.llaves where id = $1", [id]);
const quedo = async (suya: Conectada) => ({ conexion: (await canalDe(suya)).conexion, ...(await llaveDe(suya.llave)) });
const viajeDe = ({ intento }: Viaje) => sola("select paso, motivo, opciones from redes_privadas.intentos where id = $1", [intento]);

const CONECTADA = { conexion: "bien", estado: "activa", retirada_por: null, tirada: false };
const POR_RECONECTAR = { conexion: "reconectar", estado: "retirada", retirada_por: "revocada", tirada: true };
const SUELTA = { ...POR_RECONECTAR, conexion: "desconectada" };

/** Todo lo que un aviso puede tocar. */
const TABLAS = ["redes_privadas.intentos", "redes_privadas.llaves", "public.canales_meta", "public.canales_whatsapp"];
const loGuardado = (tablas = TABLAS, base = db) => Promise.all(tablas.map((tabla) => filas(`select * from ${tabla} order by 1`, [], base)));

// --- Quita el permiso ---

for (const red of LAS_TRES) {
  test(`${red}: quien quita el permiso se queda sin su llave, y su cuenta por reconectar; las de los demas siguen`, async () => {
    const [ana, beto] = [nuevaPersona(), nuevaPersona()];
    const suya = await conectarCon(ana, await nuevaTienda(db), red);
    const deBeto = await conectarCon(beto, await nuevaTienda(db), red);
    const sinAnotar = await conectarCon(null, await nuevaTienda(db), red);
    assert.equal(await quitaElPermiso(ana), 1);
    assert.deepEqual([await quedo(suya), await quedo(deBeto), await quedo(sinAnotar)], [POR_RECONECTAR, CONECTADA, CONECTADA]);
    assert.equal(await r.leer(red, suya.canal, suya.tienda), null);
    assert.ok(await r.leer(red, deBeto.canal, deBeto.tienda));
  });
}

test("se va todo lo de esa persona: sus dos redes, y lo que conecto en otra tienda", async () => {
  const ana = nuevaPersona();
  const [tienda, otra] = [await nuevaTienda(db), await nuevaTienda(db)];
  const suyas = [await conectarCon(ana, tienda, "instagram"), await conectarCon(ana, tienda, "messenger"), await conectarCon(ana, otra, "messenger")];
  assert.equal(await quitaElPermiso(ana), 3);
  for (const suya of suyas) assert.deepEqual(await quedo(suya), POR_RECONECTAR, suya.red);
});

test("la llave que dio despues de ese aviso no se toca, por mas que se repita", async () => {
  const ana = nuevaPersona();
  const haceUnaHora = Date.now() - HORA;
  const tienda = await nuevaTienda(db);
  const primera = await conectarCon(ana, tienda);
  await filas("update redes_privadas.llaves set created_at = $2 where id = $1", [primera.llave, hora(haceUnaHora - HORA)]);
  assert.equal(await quitaElPermiso(ana, haceUnaHora), 1);

  const segunda = await conectarCon(ana, tienda, "messenger", primera.cuenta);
  assert.equal(segunda.canal, primera.canal);
  const { viaje, llave: porConfirmar } = await r.hastaConfirmar(tienda, "instagram", [pagina()]);
  await anotar(porConfirmar.id, ana);
  const antes = await loGuardado();
  assert.equal(await quitaElPermiso(ana, haceUnaHora), 0);
  await pideElBorrado(ana, haceUnaHora);
  assert.deepEqual(await loGuardado(), antes, "ni la que ya usa ni la que espera que la confirmen");

  assert.equal(await quitaElPermiso(ana), 2, "uno firmado ahora si");
  assert.deepEqual([await quedo(segunda), (await viajeDe(viaje)).paso], [POR_RECONECTAR, "fallido"]);
});

test("los relojes de Meta y de la base pueden ir un minuto distintos, y no mas", async () => {
  const firmado = Date.now() - HORA;
  for (const [despues, alcanza] of [[-MINUTO, true], [50_000, true], [70_000, false]] as const) {
    const ana = nuevaPersona();
    const suya = await conectarCon(ana, await nuevaTienda(db));
    await filas("update redes_privadas.llaves set created_at = $2 where id = $1", [suya.llave, hora(firmado + despues)]);
    assert.equal(await quitaElPermiso(ana, firmado), alcanza ? 1 : null, String(despues));
    assert.deepEqual(await quedo(suya), alcanza ? POR_RECONECTAR : CONECTADA, String(despues));
  }
});

test("lo que esperaba confirmacion se tira y su viaje se cierra; los otros viajes de la tienda siguen", async () => {
  const [ana, beto] = [nuevaPersona(), nuevaPersona()];
  const [tienda, suya, otra] = [await nuevaTienda(db), pagina(), pagina()];
  const { viaje, llave } = await r.hastaConfirmar(tienda, "messenger", [suya]);
  const { viaje: deBeto, llave: laDeBeto } = await r.hastaConfirmar(tienda, "instagram", [otra]);
  for (const [cual, quien] of [[llave, ana], [laDeBeto, beto]] as const) assert.equal(await anotar(cual.id, quien), true);
  const aMedias = await r.deVuelta(tienda, "messenger");

  assert.equal(await quitaElPermiso(ana), 1);
  assert.deepEqual(await llaveDe(llave.id), { estado: "retirada", retirada_por: "cancelada", tirada: true });
  assert.deepEqual(await viajeDe(viaje), { paso: "fallido", motivo: "cancelada", opciones: [] });
  assert.equal(await r.ver(tienda, viaje.comprobante), null);
  await rechaza(r.terminar(viaje, suya.cuenta_id), "55000", TEXTOS.yaNoVale);

  assert.equal((await viajeDe(aMedias)).paso, "de_vuelta");
  assert.ok(await r.terminar(deBeto, otra.cuenta_id));
});

test("tirar lo que esperaba confirmacion no desconecta la cuenta que ya tiene la llave de otra persona", async () => {
  const [ana, beto] = [nuevaPersona(), nuevaPersona()];
  const deBeto = await conectarCon(beto, await nuevaTienda(db));
  for (const avisar of [quitaElPermiso, pideElBorrado]) {
    const { llave } = await r.hastaConfirmar(deBeto.tienda, "messenger", [deBeto.cuenta]);
    await anotar(llave.id, ana);
    await avisar(ana);
    assert.equal((await llaveDe(llave.id)).retirada_por, "cancelada");
    assert.deepEqual(await quedo(deBeto), CONECTADA);
  }
});

test("repetido no cambia nada, ni regresa la cuenta que su tienda ya solto", async () => {
  const ana = nuevaPersona();
  const suya = await conectarCon(ana, await nuevaTienda(db));
  assert.equal(await quitaElPermiso(ana), 1);
  const antes = await loGuardado();
  assert.equal(await quitaElPermiso(ana), 0);
  assert.deepEqual(await loGuardado(), antes, "ni desde cuando esta asi");

  await r.desconectar(suya.tienda, "messenger", suya.canal);
  assert.equal(await quitaElPermiso(ana), 0);
  assert.equal((await quedo(suya)).conexion, "desconectada");
});

// --- Pide que se borre lo suyo ---

for (const red of LAS_TRES) {
  test(`${red}: pedir el borrado suelta la cuenta, llegue antes o despues del otro aviso`, async () => {
    // Al quitar la app salen los dos, y no se sabe cual llega primero.
    for (const avisos of [[pideElBorrado], [quitaElPermiso, pideElBorrado], [pideElBorrado, quitaElPermiso]]) {
      const ana = nuevaPersona();
      const suya = await conectarCon(ana, await nuevaTienda(db), red);
      const ajena = await conectarCon(nuevaPersona(), await nuevaTienda(db), red);
      for (const avisar of avisos) await avisar(ana);
      assert.deepEqual([await quedo(suya), await quedo(ajena)], [SUELTA, CONECTADA]);
    }
  });
}

test("deja de guardarse lo que le escriban, y lo que ya estaba no se borra aqui", async () => {
  const ana = nuevaPersona();
  const suya = await conectarCon(ana, await nuevaTienda(db));
  const conversaciones = () => loGuardado(["public.conversaciones_meta", "public.mensajes_meta"]);
  assert.equal(await leEscriben(suya), "nuevos");
  await quitaElPermiso(ana);
  assert.equal(await leEscriben(suya), "nuevos", "con el permiso quitado se guarda lo que Meta todavia mande");
  const antes = await conversaciones();
  await pideElBorrado(ana);
  assert.equal(await leEscriben(suya), "sin_canal");
  assert.deepEqual(await conversaciones(), antes);
});

test("si despues la conecto otra persona ya no es suya, aunque la de ahora tambien se caiga", async () => {
  const [ana, beto] = [nuevaPersona(), nuevaPersona()];
  const deAna = await conectarCon(ana, await nuevaTienda(db));
  const deBeto = await conectarCon(beto, deAna.tienda, "messenger", deAna.cuenta);
  assert.equal(deBeto.canal, deAna.canal);
  assert.equal(await quitaElPermiso(ana), 0);
  await pideElBorrado(ana);
  assert.deepEqual(await quedo(deBeto), CONECTADA);

  // Por reconectar se sigue guardando lo que llegue: Ana ya no decide sobre eso.
  await r.anotar(deBeto.llave, "reconectar");
  await pideElBorrado(ana);
  assert.deepEqual(await quedo(deBeto), POR_RECONECTAR);
  await pideElBorrado(beto);
  assert.deepEqual(await quedo(deBeto), SUELTA);
});

/** La hora de una llave es la de cuando empezo quien la cambio: si dos lo hacen a la vez, la de antes puede quedar despues. */
const dejarDespues = (llave: string) => filas("update redes_privadas.llaves set updated_at = now() + interval '1 second' where id = $1", [llave]);

test("es de quien tiene la llave en uso, aunque la de antes diga una hora posterior", async () => {
  for (const comoSeFue of ["reemplazada", "revocada"]) {
    const [ana, beto] = [nuevaPersona(), nuevaPersona()];
    const deAna = await conectarCon(ana, await nuevaTienda(db));
    if (comoSeFue === "revocada") await quitaElPermiso(ana);
    const deBeto = await conectarCon(beto, deAna.tienda, "messenger", deAna.cuenta);
    assert.equal((await llaveDe(deAna.llave)).retirada_por, comoSeFue);
    await dejarDespues(deAna.llave);
    await pideElBorrado(ana);
    assert.deepEqual(await quedo(deBeto), CONECTADA, comoSeFue);
  }
});

test("si nadie la tiene en uso es de la ultima, no de la que esa reemplazo, aunque diga una hora posterior", async () => {
  const [ana, beto] = [nuevaPersona(), nuevaPersona()];
  const deAna = await conectarCon(ana, await nuevaTienda(db));
  const deBeto = await conectarCon(beto, deAna.tienda, "messenger", deAna.cuenta);
  await r.anotar(deBeto.llave, "reconectar");
  await dejarDespues(deAna.llave);
  await pideElBorrado(ana);
  assert.deepEqual(await quedo(deBeto), POR_RECONECTAR);
  await pideElBorrado(beto);
  assert.deepEqual(await quedo(deBeto), SUELTA);
});

test("queda dicho hasta cuando se guardo lo suyo: lo que entro antes de cortarla es para borrar, lo de despues no", async () => {
  const [ana, tienda, haceUnaHora] = [nuevaPersona(), await nuevaTienda(db), Date.now() - HORA];
  const suya = await conectarCon(ana, tienda);
  await filas("update redes_privadas.llaves set created_at = $2 where id = $1", [suya.llave, hora(haceUnaHora - HORA)]);
  /** De cada mensaje de esa cuenta, si es para borrar. */
  const paraBorrar = async () => (await filas<{ si: boolean }>(
    `select m.created_at <= s.cortada_at as si from public.mensajes_meta m join public.conversaciones_meta c on c.id = m.conversacion_id,
            redes_privadas.solicitudes_de_borrado s where c.canal_id = $1 and s.usuario_meta_id = $2 order by m.created_at`, [suya.canal, ana])).map(({ si }) => si);

  // Meta lo firmo hace una hora, y mientras llegaba se guardo un mensaje.
  assert.equal(await leEscriben(suya), "nuevos");
  await pideElBorrado(ana, haceUnaHora);
  assert.deepEqual(await paraBorrar(), [true]);

  await conectarCon(ana, tienda, "messenger", suya.cuenta);
  assert.equal(await leEscriben(suya), "nuevos");
  for (const firmado of [haceUnaHora, haceUnaHora - HORA]) await pideElBorrado(ana, firmado);
  assert.deepEqual(await paraBorrar(), [true, false], "repetido o viejo no alcanza lo que conecto despues");
  await pideElBorrado(ana);
  assert.deepEqual(await paraBorrar(), [true, true], "si lo vuelve a pedir, si");
});

test("mientras la solicitud siga abierta, otro aviso de la misma persona es la misma", async () => {
  const [ana, beto] = [nuevaPersona(), nuevaPersona()];
  const ahora = Math.floor(Date.now() / 1000) * 1000;
  const codigo = await pideElBorrado(ana, ahora - HORA);
  assert.match(codigo, /^[0-9a-f]{32}$/);
  const solicitudes = () => filas("select codigo, firmada_at, recibida_at from redes_privadas.solicitudes_de_borrado where usuario_meta_id = $1", [ana]);
  const [primera] = await solicitudes();

  // Vale hasta el mas nuevo: lo que conecto entre los dos tambien es para borrar.
  for (const firmado of [ahora, ahora - 2 * HORA]) {
    assert.equal(await pideElBorrado(ana, firmado), codigo);
    assert.deepEqual(await solicitudes(), [{ ...primera, firmada_at: new Date(ahora) }]);
  }
  assert.notEqual(await pideElBorrado(beto), codigo);
});

test("con el codigo se ve cuando llego, si habia algo suyo y si ya termino, y nada mas", async () => {
  const ana = nuevaPersona();
  await conectarCon(ana, await nuevaTienda(db));
  const antes = Date.now();
  const codigo = await pideElBorrado(ana);
  const vista = await verSolicitud(codigo);
  assert.deepEqual(Object.keys(vista!).sort(), ["encontrada", "recibida_at", "terminada"]);
  assert.deepEqual([vista!.encontrada, vista!.terminada], [true, false]);
  const llego = Date.parse(String(vista!.recibida_at));
  assert.ok(llego >= antes - 1000 && llego <= Date.now() + 1000, String(vista!.recibida_at));
  for (const otro of [randomUUID().replaceAll("-", ""), codigo.toUpperCase(), codigo.slice(1), ana, "", null]) assert.equal(await verSolicitud(otro), null);
});

test("al terminarla no puede quedar de quien era, ni en la llave que se tiro, y si vuelve a pedirlo es otra", async () => {
  const [ana, beto, tienda] = [nuevaPersona(), nuevaPersona(), await nuevaTienda(db)];
  const suya = await conectarCon(ana, tienda);
  const ajena = await conectarCon(beto, await nuevaTienda(db));
  await quitaElPermiso(beto);
  const codigo = await pideElBorrado(ana);
  const deQuien = async (llave: string) => (await sola("select usuario_meta_id from redes_privadas.llaves where id = $1", [llave])).usuario_meta_id;
  // Las que dio despues no son de esta solicitud: ni la que ya se cayo, ni la que usa. Con ellas se encuentran sus cuentas si lo vuelve a pedir.
  const [otraVez, ahora] = [await conectarCon(ana, tienda, "messenger", suya.cuenta), await conectarCon(ana, tienda, "instagram")];
  await filas("update redes_privadas.llaves set created_at = now() + interval '5 minutes' where id = any($1)", [[otraVez.llave, ahora.llave]]);
  await r.anotar(otraVez.llave, "reconectar");
  const cambiar = (que: string) => filas(`update redes_privadas.solicitudes_de_borrado set ${que} where codigo = $1`, [codigo]);
  await rechaza(cambiar("terminada_at = now()"), "23514");
  await rechaza(cambiar("usuario_meta_id = null"), "23514");
  assert.equal((await verSolicitud(codigo))!.terminada, false);
  await cambiar("terminada_at = now(), usuario_meta_id = null");
  assert.equal((await verSolicitud(codigo))!.terminada, true);
  assert.ok(!JSON.stringify(await sola("select * from redes_privadas.solicitudes_de_borrado where codigo = $1", [codigo])).includes(ana));
  assert.deepEqual(await Promise.all([suya, otraVez, ahora, ajena].map(({ llave }) => deQuien(llave))), [null, ana, ana, beto]);

  const otra = await pideElBorrado(ana);
  assert.notEqual(otra, codigo);
  assert.equal(await pideElBorrado(ana), otra);
});

test("de alguien que aqui nadie conoce no cambia nada, y se dice que no se encontro, tambien ya terminada", async () => {
  await conectarCon(nuevaPersona(), await nuevaTienda(db));
  // Puede ser suya: la llave se guardo sin anotar de quien es, y sigue conectada.
  await conectarCon(null, await nuevaTienda(db));
  const antes = await loGuardado();
  const alguien = nuevaPersona();
  assert.equal(await quitaElPermiso(alguien), null);
  const { codigo, encontrada } = await solicitar(alguien);
  assert.equal(encontrada, false);
  assert.deepEqual(await loGuardado(), antes);
  const comoVa = async () => (({ encontrada, terminada }) => ({ encontrada, terminada }))((await verSolicitud(codigo))!);
  assert.deepEqual(await comoVa(), { encontrada: false, terminada: false });
  await filas("update redes_privadas.solicitudes_de_borrado set terminada_at = now(), usuario_meta_id = null where codigo = $1", [codigo]);
  assert.deepEqual(await comoVa(), { encontrada: false, terminada: true });
});

test("si aqui hubo una llave suya se encontro, aunque ya no sirviera cuando lo pidio", async () => {
  const YA_NO_SIRVE: Array<(suya: Conectada, ana: string) => Promise<unknown>> = [
    (_, ana) => quitaElPermiso(ana),
    ({ tienda, red, canal }) => r.desconectar(tienda, red, canal),
    ({ tienda, red, cuenta }) => conectarCon(nuevaPersona(), tienda, red, cuenta),
  ];
  for (const tirarla of YA_NO_SIRVE) {
    const ana = nuevaPersona();
    await tirarla(await conectarCon(ana, await nuevaTienda(db)), ana);
    assert.equal(await quitaElPermiso(ana), 0);
    assert.equal((await solicitar(ana)).encontrada, true, String(tirarla));
  }
  // Solo si ya estaba cuando Meta lo firmo.
  const beto = nuevaPersona();
  await conectarCon(beto, await nuevaTienda(db));
  assert.equal((await solicitar(beto, Date.now() - HORA)).encontrada, false);
  assert.equal((await solicitar(beto)).encontrada, true, "uno firmado ahora si");
  await filas("update redes_privadas.llaves set usuario_meta_id = null where usuario_meta_id = $1", [beto]);
  assert.equal((await solicitar(beto)).encontrada, true, "lo que se quito, se quito");
});

test("si luego se sabe cual era su llave, se anota y se repite: se le quita, y sigue siendo la misma solicitud", async () => {
  const ana = nuevaPersona();
  const suya = await conectarCon(null, await nuevaTienda(db));
  const { codigo } = await solicitar(ana);
  assert.deepEqual(await quedo(suya), CONECTADA);
  assert.equal(await anotar(suya.llave, ana), true);
  assert.deepEqual(await solicitar(ana), { codigo, encontrada: true });
  assert.deepEqual(await quedo(suya), SUELTA);
});

// --- De quien es cada llave ---

test("se anota mientras la llave exista, y un dato malo no ensena la fila", async () => {
  const [ana, beto] = [nuevaPersona(), nuevaPersona()];
  const { viaje, llave } = await r.hastaConfirmar(await nuevaTienda(db), "messenger", [pagina()]);
  const deQuien = async () => (await sola("select usuario_meta_id from redes_privadas.llaves where id = $1", [llave.id])).usuario_meta_id;
  assert.equal(await deQuien(), null);
  assert.equal(await anotar(llave.id, ana), true);
  for (const malo of ["1234", "12345a", "persona", " ", "1".repeat(33)]) {
    const { message, detail, hint, where } = await rechaza(anotar(llave.id, malo), "23514", "Ese no es un usuario de Meta.");
    assert.ok(!JSON.stringify([message, detail, hint, where]).includes(llave.cifrada));
  }
  assert.equal(await anotar(llave.id, null), false);
  assert.equal(await anotar(randomUUID(), beto), false);
  assert.equal(await deQuien(), ana);

  await r.cancelar(viaje.navegador);
  assert.equal(await anotar(llave.id, beto), false);
  assert.equal(await deQuien(), ana);
});

test("sin saber de quien es el aviso o cuando se firmo, no se hace nada", async () => {
  const ana = nuevaPersona();
  await conectarCon(ana, await nuevaTienda(db));
  const antes = await loGuardado([...TABLAS, "redes_privadas.solicitudes_de_borrado"]);
  for (const funcion of ["quitar_permiso_de_meta", "pedir_borrado_de_meta"]) {
    for (const [quien, cuando] of [[null, hora(Date.now())], ["la-persona", hora(Date.now())], [ana, null]]) {
      const { message, detail } = await rechaza(r.servidor(funcion, { p_usuario_meta_id: quien, p_firmada_at: cuando }), "22023");
      assert.ok(!JSON.stringify([message, detail]).includes(quien ?? ana), "el error no dice quien");
    }
  }
  assert.deepEqual(await loGuardado([...TABLAS, "redes_privadas.solicitudes_de_borrado"]), antes);
});

// --- Quien puede ---

test("las llama solo el servidor, y a lo privado no entra ni el directo", async () => {
  const [tienda, ana] = [await nuevaTienda(db), nuevaPersona()];
  const codigo = await pideElBorrado(ana);
  const LLAMADAS: Record<string, Fila> = {
    anotar_usuario_de_llave: { p_llave_id: randomUUID(), p_usuario_meta_id: ana },
    quitar_permiso_de_meta: { p_usuario_meta_id: ana, p_firmada_at: hora(Date.now()) },
    pedir_borrado_de_meta: { p_usuario_meta_id: ana, p_firmada_at: hora(Date.now()) },
    ver_solicitud_de_borrado: { p_codigo: codigo },
  };
  const GENTE: Array<[Papel, string | null]> = [["anon", null], ["authenticated", tienda], ["authenticated", ADMIN]];
  for (const [funcion, argumentos] of Object.entries(LLAMADAS)) {
    for (const [papel, quien] of GENTE) await rechaza(llamar(db, papel, quien, funcion, argumentos), "42501");
    await llamar(db, "service_role", null, funcion, argumentos);
  }
  for (const [papel, quien] of [...GENTE, ["service_role", null] as const]) {
    for (const directo of [
      "select * from redes_privadas.solicitudes_de_borrado",
      "select usuario_meta_id from redes_privadas.llaves",
      `select redes_privadas.retirar_lo_de('${ana}', now(), 'desconectada')`,
    ]) await rechaza(como(db, papel, quien, directo), "42501");
  }
});

// --- Aplicarla y quitarla ---

const sinLedger = <T extends { ledger: string[] }>({ ledger: _, ...resto }: T) => resto;

test("solo agrega: una columna, una tabla con su disparador y cuatro funciones, y nada de lo que habia cambia", async () => {
  const base = await crear(MIGRACION, SOLTAR);
  try {
    const antes = sinLedger(await foto(base));
    await aplicar(base, AVISOS);
    const ahora = sinLedger(await foto(base));
    const nuevas = Object.fromEntries(Object.entries(ahora).map(([que, lista]) => {
      const [deAntes, deAhora] = [antes[que as keyof typeof antes], lista].map((una) => una.map((linea: unknown) => JSON.stringify(linea)));
      assert.deepEqual(deAntes!.filter((linea) => !deAhora!.includes(linea)), [], `${que}: falta algo`);
      return [que, deAhora!.filter((linea) => !deAntes!.includes(linea)).map((linea) => JSON.parse(linea) as unknown)];
    }));
    assert.deepEqual((nuevas.funciones as Array<{ firma: string; permisos: string }>).map(({ firma, permisos }) => [firma, permisos.replace(/ ?postgres:EXECUTE ?/, "")]), [
      ["public.anotar_usuario_de_llave(uuid,text)", "service_role:EXECUTE"],
      ["public.pedir_borrado_de_meta(text,timestamp with time zone)", "service_role:EXECUTE"],
      ["public.quitar_permiso_de_meta(text,timestamp with time zone)", "service_role:EXECUTE"],
      ["public.ver_solicitud_de_borrado(text)", "service_role:EXECUTE"],
    ]);
    const deLaTabla = (linea: unknown) => /^redes_privadas[ .]solicitudes_de_borrado /.test(String(linea));
    assert.deepEqual((nuevas.columnas as string[]).filter((linea) => !deLaTabla(linea)), ["redes_privadas llaves usuario_meta_id text YES"]);
    assert.ok((nuevas.columnas as string[]).some(deLaTabla));
    assert.deepEqual((nuevas.permisos as string[]).map((linea) => linea.split(" ").slice(0, 2)), [["disparador", "redes_privadas.solicitudes_de_borrado"]]);
    for (const que of ["esquemas", "tareas"]) assert.deepEqual(nuevas[que], [], que);
  } finally {
    await base.close();
  }
});

test("el texto no lleva ninguna orden de borrar, ni su propia transaccion", async () => {
  const sql = await leerDelRepo(AVISOS);
  assert.doesNotMatch(sql, /\b(?:delete|drop|truncate)\b/i);
  assert.doesNotMatch(sql, /^\s*(?:begin|commit)\s*;/im);
});

test("se puede aplicar otra vez, ya con llaves anotadas y solicitudes abiertas", async () => {
  const base = await crear(MIGRACION, SOLTAR, AVISOS);
  try {
    const pasos = pasosEn(base, cofre);
    const { llave } = await pasos.conectar(await nuevaTienda(base), "messenger", pagina());
    assert.equal(await anotar(llave.id, nuevaPersona(), pasos), true);
    await pasos.servidor("pedir_borrado_de_meta", { p_usuario_meta_id: nuevaPersona(), p_firmada_at: hora(Date.now()) });
    const todo = async () => ({ ...(await foto(base)), guardado: await loGuardado([...TABLAS, "redes_privadas.solicitudes_de_borrado"], base) });
    const primera = await todo();
    await aplicar(base, AVISOS);
    assert.deepEqual(await todo(), primera);
  } finally {
    await base.close();
  }
});

test("sin las dos migraciones de las que parte no se aplica nada", async () => {
  const base = await crear();
  try {
    for (const [migracion, falta] of [[MIGRACION, /20261228000000/], [SOLTAR, /20261228001000/]] as const) {
      const antes = await foto(base);
      await rechaza(aplicar(base, AVISOS), "P0001", falta);
      assert.deepEqual(await foto(base), antes);
      await aplicar(base, migracion);
    }
    await aplicar(base, AVISOS);
  } finally {
    await base.close();
  }
});

test("la reversion deja la base como estaba, se puede repetir, y la migracion vuelve a entrar", async () => {
  const base = await crear(MIGRACION, SOLTAR);
  try {
    const pasos = pasosEn(base, cofre);
    const cuenta = pagina();
    const { llave, canal } = await pasos.conectar(await nuevaTienda(base), "messenger", cuenta);
    const estaba = async () => ({ ...(await foto(base)), guardado: await loGuardado(TABLAS, base) });
    const antes = await estaba();
    for (let vez = 0; vez < 2; vez++) {
      await aplicar(base, AVISOS);
      assert.equal(await anotar(llave.id, nuevaPersona(), pasos), true);
      for (let otra = 0; otra < 2; otra++) await revertir(base, REVERSION_DE_AVISOS);
      const { guardado, ...forma } = await estaba();
      assert.deepEqual(forma, sinGuardado(antes));
      assert.deepEqual(guardado.map((tabla) => tabla.map(sinFecha)), antes.guardado.map((tabla) => tabla.map(sinFecha)), "la cuenta sigue conectada");
    }
    assert.equal((await filas("select conexion from public.canales_meta where id = $1", [canal], base))[0]!.conexion, "conectando");
  } finally {
    await base.close();
  }
});
const sinGuardado = <T extends { guardado: unknown }>({ guardado: _, ...resto }: T) => resto;
const sinFecha = ({ updated_at: _, ...resto }: Fila) => resto;

test("con una solicitud sin terminar no se quita: se perderia de quien es", async () => {
  const base = await crear(MIGRACION, SOLTAR, AVISOS);
  try {
    await pasosEn(base, cofre).servidor("pedir_borrado_de_meta", { p_usuario_meta_id: nuevaPersona(), p_firmada_at: hora(Date.now()) });
    const antes = await foto(base);
    await rechaza(revertir(base, REVERSION_DE_AVISOS), "P0001", /sin terminar/);
    assert.deepEqual(await foto(base), antes);
    await filas("update redes_privadas.solicitudes_de_borrado set terminada_at = now(), usuario_meta_id = null", [], base);
    await revertir(base, REVERSION_DE_AVISOS);
  } finally {
    await base.close();
  }
});

test("para quitar tambien las otras dos, esta va primero; al final no queda nada de ninguna", async () => {
  const base = await crear();
  try {
    const sinNinguna = await foto(base);
    for (const migracion of [MIGRACION, SOLTAR, AVISOS]) await aplicar(base, migracion);
    const conLasTres = await foto(base);
    // Cada una pide la que va antes. Sin la segunda se volveria a guardar lo que llegue de quien pidio que se borre lo suyo.
    await rechaza(revertir(base, REVERSION), "P0001", /20261228001000/);
    await rechaza(revertir(base, REVERSION_DE_SOLTAR), "P0001", /20261229000300/);
    assert.deepEqual(await foto(base), conLasTres);
    for (const reversion of [REVERSION_DE_AVISOS, REVERSION_DE_SOLTAR, REVERSION]) await revertir(base, reversion);
    assert.deepEqual(await foto(base), sinNinguna);
  } finally {
    await base.close();
  }
});
