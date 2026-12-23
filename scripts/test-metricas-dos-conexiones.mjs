/**
 * Metricas de comportamiento con dos conexiones a la vez, en un PostgreSQL de verdad.
 *
 * test-metricas-sql.mjs corre en PGlite, que tiene una sola conexion: no puede ver quien espera a quien.
 * Aqui se cruzan de verdad dos tarjetas que piden sesion, y alguien que sale del piloto mientras abre su
 * panel, mientras administracion abre el suyo, mientras ven su tarjeta o mientras le escriben.
 *
 * La base es la misma de aquella prueba. Con un servidor vacio y las variables PG* puestas:
 *   node scripts/test-metricas-sql.mjs --base-output base.sql
 *   psql -qX -v ON_ERROR_STOP=1 -o /dev/null -f base.sql
 *   node scripts/test-metricas-dos-conexiones.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as pausa } from 'node:timers/promises';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [VENDE, COMPRA, ADMIN, TARJETA, OTRA_TARJETA, CHAT] = [1, 3, 4, 101, 102, 201].map(id);
const BIEN = '00000';

/** Una sesion de psql. Si lo que pide espera un candado, la promesa espera con ella. */
class Conexion {
  constructor(nombre) {
    this.nombre = nombre;
    this.psql = spawn('psql', ['-qAtX'], {
      env: { ...process.env, PGAPPNAME: nombre, PGOPTIONS: '-c statement_timeout=20000' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.lineas = createInterface({ input: this.psql.stdout })[Symbol.asyncIterator]();
  }

  async pedir(sql) {
    this.psql.stdin.write(`${sql};\n\\echo FIN :SQLSTATE\n`);
    const filas = [];
    for (;;) {
      const { value, done } = await this.lineas.next();
      if (done) throw new Error(`${this.nombre} se desconecto`);
      if (value.startsWith('FIN ')) return { valor: filas.join('\n'), codigo: value.slice(4) };
      filas.push(value);
    }
  }

  /** Abre una transaccion como la abre la API: con el rol y la cuenta de quien pide. */
  async entrar(cuenta) {
    await this.pedir('BEGIN');
    await this.pedir('SET LOCAL ROLE authenticated');
    await this.pedir(`SELECT set_config('request.jwt.claim.sub','${cuenta}',true),set_config('request.jwt.claims','{"aal":"aal2"}',true)`);
  }

  cerrar() {
    this.psql.stdin.end();
  }
}

const vigia = new Conexion('vigia');

async function hacer(sql) {
  const { valor, codigo } = await vigia.pedir(sql);
  assert.equal(codigo, BIEN, sql);
  return valor;
}

/** Hasta que otra conexion tenga detenida a esta. Si nadie la detiene, el candado no esta. */
async function seDetiene(conexion) {
  for (let intento = 0; intento < 60; intento++) {
    const detenida = await hacer(`SELECT count(*) FROM pg_stat_activity
      WHERE application_name='${conexion.nombre}' AND cardinality(pg_blocking_pids(pid))>0`);
    if (detenida === '1') return;
    await pausa(50);
  }
  assert.fail(`${conexion.nombre} no espero a nadie`);
}

const sesion = (tarjeta) => `SELECT iniciar_sesion_metricas('${tarjeta}')->>'sesion_id'`;
const senal = (n, deSesion) => `SELECT registrar_evento_comportamiento('explore_impression','${TARJETA}','inicio','${id(n)}','${deSesion}')->>'capturado'`;
const mensaje = (n, consulta) => `INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES('${id(n)}','${CHAT}','${COMPRA}','hola','${consulta}')`;
const CONSULTA = `SELECT crear_contexto_consulta_metricas('${CHAT}','${TARJETA}')->>'contexto_id'`;
const PANEL = `SELECT r->>'panel_habilitado',coalesce(r#>>'{resumen,impresiones,valor}','sin cifra') FROM (SELECT obtener_metricas_vendedor(30) r) x`;
const PANEL_ADMIN = `SELECT coalesce(p#>>'{impresiones,valor}','sin cifra')
  FROM (SELECT obtener_metricas_admin(30) r) x,jsonb_array_elements(r->'publicaciones') p WHERE p->>'id'='${TARJETA}'`;
const SALIR = `DELETE FROM metricas_privadas.piloto_vendedores WHERE vendedor_id='${VENDE}'`;

/** Lo que pide alguien en su propia transaccion, ya guardado. */
async function comoLaApi(conexion, cuenta, sql) {
  await conexion.entrar(cuenta);
  const { valor, codigo } = await conexion.pedir(sql);
  assert.equal(codigo, BIEN);
  await conexion.pedir('COMMIT');
  return valor;
}

const crudo = () => hacer(`SELECT (SELECT count(*) FROM metricas_privadas.senales WHERE vendedor_id='${VENDE}')
  +(SELECT count(*) FROM metricas_privadas.episodios WHERE vendedor_id='${VENDE}')
  +(SELECT count(*) FROM metricas_privadas.contextos WHERE vendedor='${VENDE}')
  +(SELECT count(*) FROM metricas_privadas.hechos WHERE vendedor_id='${VENDE}')`);
const fallos = () => hacer('SELECT coalesce(sum(fallos),0) FROM metricas_privadas.salud');
const llego = (n) => hacer(`SELECT count(*) FROM messages WHERE id='${id(n)}'`);

// Cinco personas que vieron la tarjeta en la semana del reporte: el minimo para que el panel de una cifra.
const SEMANA = `(date_trunc('week',now() AT TIME ZONE 'America/Mexico_City')-interval '14 days') AT TIME ZONE 'America/Mexico_City'`;
const cinco = (base) => `('00000000-0000-4000-8000-00000000'||${base}||n)::uuid`;
await hacer(`INSERT INTO auth.users(id,email_confirmed_at) SELECT ${cinco("'700'")},now() FROM generate_series(1,5) n`);
await hacer(`INSERT INTO profiles(id,nombre) SELECT ${cinco("'700'")},'fixture' FROM generate_series(1,5) n`);
await hacer("UPDATE metricas_privadas.configuracion SET captura=true,panel=true,inicio=now()-interval '60 days' WHERE id");
await hacer(`INSERT INTO metricas_privadas.cobertura SELECT m,'todas',dia::date,true
  FROM unnest(ARRAY['visual','dominio']) m,generate_series(now()-interval '40 days',now(),interval '1 day') dia`);

let casos = 0;
async function caso(nombre, prueba) {
  // Cada caso empieza igual: en el piloto desde hace dos meses, con un reporte que da 5 y sin sesiones de otros casos.
  await hacer('DELETE FROM metricas_privadas.piloto_vendedores');
  await hacer('DELETE FROM metricas_privadas.sesiones');
  await hacer('DELETE FROM metricas_privadas.publicaciones_cerradas');
  await hacer('DELETE FROM metricas_privadas.salud');
  await hacer(`INSERT INTO metricas_privadas.piloto_vendedores VALUES('${VENDE}',now()-interval '60 days')`);
  await hacer(`INSERT INTO metricas_privadas.sesiones(id,actor) SELECT ${cinco("'710'")},${cinco("'700'")} FROM generate_series(1,5) n`);
  await hacer(`INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,recibida_en)
    SELECT ${cinco("'720'")},${cinco("'700'")},'${TARJETA}','${VENDE}',${cinco("'710'")},'explore_impression','inicio',${SEMANA}+interval '1 hour'
    FROM generate_series(1,5) n`);
  casos++;
  const una = new Conexion(`una-${casos}`);
  const otra = new Conexion(`otra-${casos}`);
  await prueba(una, otra);
  una.cerrar();
  otra.cerrar();
  console.log(`PASS ${nombre}`);
}

await caso('dos tarjetas a la vez: la segunda espera y recibe la misma sesion', async (una, otra) => {
  await una.entrar(COMPRA);
  await otra.entrar(COMPRA);
  const primera = (await una.pedir(sesion(TARJETA))).valor;
  assert.match(primera, /^[0-9a-f-]{36}$/);
  const segunda = otra.pedir(sesion(OTRA_TARJETA));
  await seDetiene(otra);
  await una.pedir('COMMIT');
  assert.equal((await segunda).valor, primera);
  await otra.pedir('COMMIT');
  assert.equal(await hacer(`SELECT count(*) FROM metricas_privadas.sesiones WHERE actor='${COMPRA}'`), '1');
});

await caso('veinte tarjetas a la vez: una sola sesion', async () => {
  const tarjetas = Array.from({ length: 20 }, (_, n) => new Conexion(`tarjeta-${n}`));
  const sesiones = await Promise.all(tarjetas.map((tarjeta) => comoLaApi(tarjeta, COMPRA, sesion(TARJETA))));
  tarjetas.forEach((tarjeta) => tarjeta.cerrar());
  assert.equal(new Set(sesiones).size, 1);
  assert.equal(await hacer(`SELECT count(*) FROM metricas_privadas.sesiones WHERE actor='${COMPRA}'`), '1');
});

await caso('sale del piloto con su panel abriendose: la salida espera a ese reporte y lo vacia', async (panel, salida) => {
  await panel.entrar(VENDE);
  assert.equal((await panel.pedir(PANEL)).valor, 'true|5');
  const sale = salida.pedir(SALIR);
  await seDetiene(salida);
  await panel.pedir('COMMIT');
  assert.equal((await sale).codigo, BIEN);
  assert.equal(await hacer(`SELECT count(*),bool_and(revocada AND contenido IS NULL) FROM metricas_privadas.publicaciones_cerradas`), '1|t');
  assert.equal(await crudo(), '0');
});

await caso('abre su panel mientras lo sacan del piloto: el panel espera y ya no trae cifras', async (panel, salida) => {
  await salida.pedir('BEGIN');
  await salida.pedir(SALIR);
  await panel.entrar(VENDE);
  const abre = panel.pedir(PANEL);
  await seDetiene(panel);
  await salida.pedir('COMMIT');
  assert.equal((await abre).valor, 'false|sin cifra');
  await panel.pedir('COMMIT');
  assert.equal(await hacer('SELECT count(*) FROM metricas_privadas.publicaciones_cerradas WHERE contenido IS NOT NULL'), '0');
});

await caso('sale del piloto mientras administracion abre su reporte: la salida lo espera y lo vacia', async (admin, salida) => {
  await admin.entrar(ADMIN);
  assert.equal((await admin.pedir(PANEL_ADMIN)).valor, '5');
  const sale = salida.pedir(SALIR);
  await seDetiene(salida);
  await admin.pedir('COMMIT');
  assert.equal((await sale).codigo, BIEN);
  assert.equal(await hacer(`SELECT ambito,revocada AND contenido IS NULL FROM metricas_privadas.publicaciones_cerradas`), 'admin|t');
});

await caso('administracion abre su reporte mientras alguien sale: espera y ya no lo cuenta', async (admin, salida) => {
  await salida.pedir('BEGIN');
  await salida.pedir(SALIR);
  await admin.entrar(ADMIN);
  const abre = admin.pedir(PANEL_ADMIN);
  await seDetiene(admin);
  await salida.pedir('COMMIT');
  assert.equal((await abre).valor, '0');
  await admin.pedir('COMMIT');
});

await caso('ven su tarjeta mientras sale: la salida espera esa vista y se la lleva', async (mira, salida) => {
  const suya = await comoLaApi(mira, COMPRA, sesion(TARJETA));
  await mira.entrar(COMPRA);
  assert.equal((await mira.pedir(senal(301, suya))).valor, 'true');
  const sale = salida.pedir(SALIR);
  await seDetiene(salida);
  await mira.pedir('COMMIT');
  assert.equal((await sale).codigo, BIEN);
  assert.equal(await crudo(), '0');
});

await caso('ven su tarjeta cuando ya va saliendo: la vista espera y no se guarda', async (mira, salida) => {
  const suya = await comoLaApi(mira, COMPRA, sesion(TARJETA));
  await salida.pedir('BEGIN');
  await salida.pedir(SALIR);
  await mira.entrar(COMPRA);
  const vista = mira.pedir(senal(302, suya));
  await seDetiene(mira);
  await salida.pedir('COMMIT');
  assert.equal((await vista).codigo, '23503');
  await mira.pedir('ROLLBACK');
  assert.equal(await crudo(), '0');
});

await caso('le escriben mientras sale: el mensaje llega y no queda nada medido', async (escribe, salida) => {
  const consulta = await comoLaApi(escribe, COMPRA, CONSULTA);
  await escribe.entrar(COMPRA);
  assert.equal((await escribe.pedir(mensaje(401, consulta))).codigo, BIEN);
  const sale = salida.pedir(SALIR);
  await seDetiene(salida);
  await escribe.pedir('COMMIT');
  assert.equal((await sale).codigo, BIEN);
  assert.deepEqual([await llego(401), await crudo(), await fallos()], ['1', '0', '0']);
});

await caso('le escriben cuando ya va saliendo: el mensaje espera, llega y no se mide', async (escribe, salida) => {
  const consulta = await comoLaApi(escribe, COMPRA, CONSULTA);
  await salida.pedir('BEGIN');
  await salida.pedir(SALIR);
  await escribe.entrar(COMPRA);
  const envio = escribe.pedir(mensaje(402, consulta));
  await seDetiene(escribe);
  await salida.pedir('COMMIT');
  assert.equal((await envio).codigo, BIEN);
  await escribe.pedir('COMMIT');
  assert.deepEqual([await llego(402), await crudo(), await fallos()], ['1', '0', '0']);
});

await caso('el peor cruce, cada quien con lo que el otro necesita: el mensaje llega de todos modos', async (escribe, salida) => {
  // El mensaje ya tiene la consulta y le falta el piloto; la salida ya tiene el piloto y le falta la consulta.
  // Para llegar ahi siempre, el mensaje se detiene justo antes de guardar su hecho.
  await hacer(`CREATE FUNCTION public.alto() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(42); RETURN NEW; END $$`);
  await hacer('CREATE TRIGGER alto BEFORE INSERT ON metricas_privadas.hechos FOR EACH ROW EXECUTE FUNCTION public.alto()');
  const consulta = await comoLaApi(escribe, COMPRA, CONSULTA);
  await hacer('SELECT pg_advisory_lock(42)');
  await escribe.entrar(COMPRA);
  const envio = escribe.pedir(mensaje(403, consulta));
  await seDetiene(escribe);
  const sale = salida.pedir(SALIR);
  await seDetiene(salida);
  // PostgreSQL busca el nudo un segundo despues de que alguien empieza a esperar: asi lo encuentra el mensaje.
  await pausa(1500);
  await hacer('SELECT pg_advisory_unlock(42)');
  assert.equal((await envio).codigo, BIEN);
  await escribe.pedir('COMMIT');
  assert.equal((await sale).codigo, BIEN);
  assert.deepEqual([await llego(403), await crudo(), await fallos()], ['1', '0', '1'], 'el dia queda anotado con un fallo');
  await hacer('DROP TRIGGER alto ON metricas_privadas.hechos');
  await hacer('DROP FUNCTION public.alto()');
});

vigia.cerrar();
console.log(`OK: ${casos} casos con dos conexiones a la vez`);
