// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261221220500_reportes_ritmo_y_aviso_anotado: cuantos reportes
// guarda una cuenta por hora, que se cuentan uno detras de otro, y que el aviso
// a la autoridad y su fila de la bitacora van juntos.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-moderacion.ts). Cada comprobacion corre en una transaccion que se
// deshace, asi que no dependen unas de otras.
//
//   pnpm exec tsx scripts/test-reportes-ritmo-y-aviso-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, fichaDeFunciones,
  nuevoProducto, nuevoReporte, rechaza, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261221220500_reportes_ritmo_y_aviso_anotado";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const NUEVAS = ["vicino_guard.aviso_a_autoridad_se_anota()", "vicino_guard.reporte_con_ritmo()"];

/** Las que van antes; la primera es la que esta exige. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

// Lo que manda /api/reports, con la sesion de la persona.
const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason)
  values ($1, 'listing', $2, $3::public.report_reason)`;
const AVISAR = `update public.critical_reports
     set authority_notified_at = now(), authority_notification_reference = $2, notes = $3
   where id = $1 and authority_notified_at is null`;
const DEMASIADOS = /demasiados reportes/i;
const POR_HORA = 10;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    const adminA = await nuevoPerfil(db);
    const modM = await nuevoPerfil(db);
    const ana = await nuevoPerfil(db);
    const beto = await nuevoPerfil(db);
    const caro = await nuevoPerfil(db);
    await darRol(db, adminA, "admin");
    await darRol(db, modM, "moderator");

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const reportar = (quien: string, motivo = "spam", producto: string = randomUUID()) =>
      comoUsuario(db, quien, () => db.query(REPORTAR, [quien, producto, motivo]));
    const noCabe = (quien: string, motivo = "spam") =>
      comoUsuario(db, quien, () => rechaza(db, REPORTAR, [quien, randomUUID(), motivo], "PT429", DEMASIADOS));
    const cuantos = async (quien: string) =>
      (await db.query<{ n: number }>("select count(*)::int as n from public.reports where reporter_id = $1", [quien])).rows[0]?.n;
    const envejecer = (quien: string, minutos: number) =>
      db.query("update public.reports set created_at = now() - make_interval(mins => $2) where reporter_id = $1", [quien, minutos]);
    const llaveTomada = async (quien: string) => (await db.query(
      `select 1 from pg_locks where locktype = 'advisory' and granted
          and ((classid::bigint << 32) | objid::bigint) = hashtextextended('reports:ritmo:' || $1::text, 0)`, [quien],
    )).rows.length === 1;

    await check("se niega si la fecha de un reporte todavia la puede fijar la sesion", async () => {
      const antes = await estado(db);
      await assert.rejects(aplicar(db, MIGRACION), /falta aplicar 20261221190500/);
      assert.deepEqual(await estado(db), antes);
    });

    for (const previa of PREVIAS) await aplicar(db, previa);
    const antes = await estado(db);
    const funcionesAntes = await fichaDeFunciones(db);

    await check("la migracion se aplica y se puede repetir", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    // -----------------------------------------------------------------------
    // Ritmo
    // -----------------------------------------------------------------------
    await prueba("una cuenta guarda 10 reportes por hora, y el siguiente responde 429", async () => {
      for (let i = 0; i < POR_HORA; i++) await reportar(ana);
      await noCabe(ana);
      await comoUsuario(db, ana, () => db.query("delete from public.reports where reporter_id = $1", [ana]));
      assert.equal(await cuantos(ana), POR_HORA, "nadie borra sus reportes para volver a empezar");
      await reportar(beto);
      assert.equal(await cuantos(beto), 1, "el tope es de cada cuenta");
    });

    await prueba("cuenta la ultima hora, y tambien los que el equipo ya cerro", async () => {
      for (let i = 0; i < POR_HORA; i++) await reportar(ana);
      await db.query("update public.reports set status = 'dismissed' where reporter_id = $1", [ana]);
      await noCabe(ana);
      await envejecer(ana, 59);
      await noCabe(ana);
      await envejecer(ana, 61);
      await reportar(ana);
      assert.equal(await cuantos(ana), POR_HORA + 1);
    });

    await prueba("un envio de varias filas cuenta cada una y entra entero o no entra", async () => {
      const varias = (n: number) => `insert into public.reports (reporter_id, target_type, target_id, reason)
        select $1::uuid, 'listing', gen_random_uuid(), 'spam' from generate_series(1, ${n})`;
      await comoUsuario(db, ana, () => rechaza(db, varias(POR_HORA + 1), [ana], "PT429", DEMASIADOS));
      assert.equal(await cuantos(ana), 0);
      await comoUsuario(db, ana, () => db.query(varias(POR_HORA), [ana]));
      await noCabe(ana);
    });

    await prueba("los reportes de una cuenta se cuentan uno detras de otro", async () => {
      assert.equal(await llaveTomada(ana), false);
      await reportar(ana);
      assert.equal(await llaveTomada(ana), true, "la llave dura hasta el final de la transaccion");
      assert.equal(await llaveTomada(beto), false);
      // PGlite tiene una sola conexion y no puede mandar dos a la vez. Lo que los
      // hace seguros es contar despues de tomar la llave, con una foto nueva.
      const { rows } = await db.query<{ cuerpo: string }>(
        "select prosrc as cuerpo from pg_proc where oid = 'vicino_guard.reporte_con_ritmo()'::regprocedure");
      const cuerpo = (rows[0]?.cuerpo ?? "").replace(/--[^\n]*/g, "");
      const llave = cuerpo.indexOf("pg_advisory_xact_lock(");
      assert.ok(llave >= 0 && cuerpo.indexOf("FROM public.reports") > llave, "el conteo va despues de la llave");
    });

    await prueba("a nombre de otra persona lo sigue rechazando la politica, sin tocar su llave", async () => {
      await comoUsuario(db, ana, () =>
        rechaza(db, REPORTAR, [beto, randomUUID(), "spam"], "42501", /row-level security/));
      assert.equal(await llaveTomada(beto), false);
      for (let i = 0; i < POR_HORA; i++) await nuevoReporte(db, beto, "listing", randomUUID());
      await comoUsuario(db, ana, () =>
        rechaza(db, REPORTAR, [beto, randomUUID(), "spam"], "42501", /row-level security/));
    });

    await prueba("repetir un reporte sigue diciendo que ya estaba", async () => {
      const producto = await nuevoProducto(db, beto);
      await reportar(ana, "spam", producto);
      await comoUsuario(db, ana, () =>
        rechaza(db, REPORTAR, [ana, producto, "spam"], "23505", /duplicate key/));
    });

    await prueba("el ocultado automatico sigue: a los 3 reportes, o al primero de seguridad infantil hasta 3 al dia", async () => {
      const oculto = async (id: string) =>
        (await db.query<{ is_hidden: boolean }>("select is_hidden from public.products_services where id = $1", [id])).rows[0]?.is_hidden;
      const uno = await nuevoProducto(db, modM);
      await reportar(ana, "spam", uno);
      await reportar(beto, "spam", uno);
      assert.equal(await oculto(uno), false);
      await reportar(caro, "spam", uno);
      assert.equal(await oculto(uno), true);

      const vistos: Array<boolean | undefined> = [];
      for (let i = 0; i < 4; i++) {
        const producto = await nuevoProducto(db, modM);
        await reportar(ana, "child_safety", producto);
        vistos.push(await oculto(producto));
      }
      assert.deepEqual(vistos, [true, true, true, false]);
    });

    await prueba("lo que escribe el servidor sin la sesion de nadie no cuenta con este tope", async () => {
      for (let i = 0; i < POR_HORA + 2; i++) await nuevoReporte(db, ana, "listing", randomUUID());
      assert.equal(await cuantos(ana), POR_HORA + 2);
      await noCabe(ana);
    });

    // -----------------------------------------------------------------------
    // Aviso a la autoridad
    // -----------------------------------------------------------------------
    const critico = async () => {
      const reporte = await nuevoReporte(db, ana, "listing", await nuevoProducto(db, beto), { motivo: "child_safety" });
      const { rows } = await db.query<{ id: string }>("select id from public.critical_reports where report_id = $1", [reporte]);
      assert.ok(rows[0]);
      return rows[0].id;
    };
    const aviso = async (id: string) =>
      (await db.query<{ con_fecha: boolean; folio: string | null; notas: string | null }>(
        `select authority_notified_at is not null as con_fecha, authority_notification_reference as folio, notes as notas
           from public.critical_reports where id = $1`, [id],
      )).rows[0];

    await prueba("registrar el aviso deja su fila en la bitacora, a nombre de quien lo registro", async () => {
      const id = await critico();
      await comoUsuario(db, adminA, () => db.query(AVISAR, [id, "FOLIO-DE-PRUEBA", "Por telefono"]));
      assert.deepEqual(await aviso(id), { con_fecha: true, folio: "FOLIO-DE-PRUEBA", notas: "Por telefono" });
      const { rows } = await db.query<{ cuadra: boolean }>(
        `select a.actor_id = $2 and a.action = 'notify_authority' and a.target_type = 'critical_report'
                and a.target_id = c.id::text and a.created_at = now()
                and a.metadata = jsonb_build_object('authority_reference', c.authority_notification_reference,
                                                    'notes', c.notes, 'notified_at', c.authority_notified_at) as cuadra
           from public.audit_log a, public.critical_reports c where c.id = $1`, [id, adminA],
      );
      assert.deepEqual(rows, [{ cuadra: true }]);
    });

    await prueba("si la bitacora no guarda la fila, el aviso tampoco se guarda", async () => {
      const id = await critico();
      await db.exec("alter table public.audit_log add constraint de_prueba check (action <> 'notify_authority')");
      await comoUsuario(db, adminA, () =>
        rechaza(db, AVISAR, [id, "FOLIO-DE-PRUEBA", null], "23514", /de_prueba/));
      assert.deepEqual(await aviso(id), { con_fecha: false, folio: null, notas: null });
    });

    await prueba("cambiar solo la nota tambien se anota; guardar lo mismo, no", async () => {
      const id = await critico();
      const nota = (texto: string) =>
        comoUsuario(db, adminA, () => db.query("update public.critical_reports set notes = $2 where id = $1", [id, texto]));
      await comoUsuario(db, adminA, () => db.query(AVISAR, [id, "FOLIO-DE-PRUEBA", "Por telefono"]));
      await nota("Por telefono");
      assert.equal((await bitacora(db)).length, 1);
      await nota("En persona");
      const filas = (await bitacora(db)).map((f) => (f.metadata as { notes: string }).notes).sort();
      assert.deepEqual(filas, ["En persona", "Por telefono"]);
    });

    await prueba("un aviso ya registrado no cambia de folio ni de fecha, y el intento no se anota", async () => {
      const id = await critico();
      await comoUsuario(db, adminA, () => db.query(AVISAR, [id, "FOLIO-DE-PRUEBA", null]));
      await comoUsuario(db, adminA, () => rechaza(db,
        "update public.critical_reports set authority_notification_reference = 'OTRO' where id = $1", [id],
        "P0001", /immutable once recorded/));
      assert.equal((await bitacora(db)).length, 1);
    });

    await prueba("si dos admin registran el mismo aviso, el segundo no cambia nada y no es un error", async () => {
      const id = await critico();
      const adminB = await nuevoPerfil(db);
      await darRol(db, adminB, "admin");
      await comoUsuario(db, adminA, () => db.query(AVISAR, [id, "FOLIO-DE-PRUEBA", null]));
      const segundo = await comoUsuario(db, adminB, () => db.query(`${AVISAR} returning id`, [id, "OTRO-FOLIO", "Otra nota"]));
      assert.deepEqual(segundo.rows, []);
      assert.deepEqual(await aviso(id), { con_fecha: true, folio: "FOLIO-DE-PRUEBA", notas: null });
      assert.equal((await bitacora(db)).length, 1);
    });

    await prueba("el aviso lo registra un admin; un moderador no lo ve ni lo cambia", async () => {
      const id = await critico();
      await comoUsuario(db, modM, () => db.query(AVISAR, [id, "FOLIO-DE-PRUEBA", null]));
      assert.equal((await aviso(id))?.con_fecha, false);
      assert.deepEqual(await bitacora(db), []);
    });

    // -----------------------------------------------------------------------
    // Forma y vuelta atras
    // -----------------------------------------------------------------------
    await check("las dos funciones nuevas no se pueden llamar con una sesion, y las demas no cambian", async () => {
      const ficha = await fichaDeFunciones(db);
      const deAntes = new Set(funcionesAntes.map((f) => f.firma));
      assert.deepEqual(ficha.filter((f) => !deAntes.has(f.firma)).map((f) => f.firma), NUEVAS);
      assert.deepEqual(ficha.filter((f) => deAntes.has(f.firma)), funcionesAntes);
      for (const f of ficha.filter(({ firma }) => NUEVAS.includes(firma))) {
        assert.equal(f.permisos, "postgres:EXECUTE", f.firma);
        assert.match(f.forma, /^t v search_path=""/, f.firma);
        assert.ok(f.nota, `${f.firma} dice para que sirve`);
      }
    });

    await check("la reversion deja todo como estaba y se puede repetir", async () => {
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), antes);
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), antes);
    });

    await check("despues de revertir se puede volver a aplicar", async () => {
      await aplicar(db, MIGRACION);
      await deshaciendo(db, async () => {
        for (let i = 0; i < POR_HORA; i++) await reportar(ana);
        await noCabe(ana);
      });
    });
  } finally {
    await db.close();
  }
  terminar();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
