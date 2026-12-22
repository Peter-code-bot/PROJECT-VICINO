// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222230000_reportes_ritmo_por_motivo: una cuenta guarda hasta 10 reportes por
// hora y, aparte, hasta 60 de seguridad infantil.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-reportes.ts). Cada comprobacion corre en una transaccion que se deshace, asi
// que no dependen unas de otras. Dos reportes a la vez no se prueban: PGlite tiene una sola
// conexion. Se prueba lo que los ordena, la llave por cuenta.
//
//   pnpm exec tsx scripts/test-reportes-ritmo-por-motivo-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, nuevoProducto, nuevoReporte, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { crearBaseDeReportes } from "./lib/pglite-reportes";
import { RECHAZOS_DE_REPORTE } from "../apps/web/lib/moderation/rechazos-de-reporte";

const NOMBRE = "20261222230000_reportes_ritmo_por_motivo";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FUNCION = "vicino_guard.reporte_con_ritmo()";

/** Las que van antes, en su orden. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
  "20261222160000_reportes_comprobados",
  "20261222170000_restauracion_y_resenas",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason)
  select $1, 'listing', cual, $2::public.report_reason from unnest($3::uuid[]) as cual`;
const INFANTIL = "child_safety";
const POR_HORA = 10;
const POR_HORA_INFANTIL = 60;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const vende = await nuevoPerfil(db);
    const ana = await nuevoPerfil(db);
    const beto = await nuevoPerfil(db);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    /** Lo que va en REPORTAR: un solo envio, cada fila sobre un anuncio distinto de otra persona. */
    const envio = async (quien: string, motivo: string, cuantas: number) => {
      const anuncios: string[] = [];
      for (let i = 0; i < cuantas; i++) anuncios.push(await nuevoProducto(db, vende));
      return [quien, motivo, anuncios];
    };
    const reportar = async (quien: string, motivo: string, cuantas = 1) => {
      const datos = await envio(quien, motivo, cuantas);
      await comoUsuario(db, quien, () => db.query(REPORTAR, datos));
    };
    /** El rechazo es el que /api/reports sabe contestar. */
    const noCabe = async (quien: string, motivo: string, cuantas = 1) => {
      const datos = await envio(quien, motivo, cuantas);
      const { PT429 } = RECHAZOS_DE_REPORTE;
      assert.ok(PT429);
      await comoUsuario(db, quien, () => rechaza(db, REPORTAR, datos, "PT429", PT429.enLaBase));
    };
    const guardados = async (tabla: "reports" | "critical_reports") =>
      (await db.query<{ n: number }>(`select count(*)::int as n from public.${tabla}`)).rows[0]?.n;
    const envejecer = (quien: string, minutos: number) =>
      db.query("update public.reports set created_at = now() - make_interval(mins => $2) where reporter_id = $1", [quien, minutos]);
    const llaveTomada = async (quien: string) => (await db.query(
      `select 1 from pg_locks where locktype = 'advisory' and granted
          and ((classid::bigint << 32) | objid::bigint) = hashtextextended('reports:ritmo:' || $1::text, 0)`, [quien],
    )).rows.length === 1;

    for (const previa of PREVIAS) await aplicar(db, previa);
    const antes = await estado(db);

    await check("si la funcion viva no es la conocida, se niega y no deja nada a medias", async () => {
      const { rows } = await db.query<{ definicion: string }>("select pg_get_functiondef($1::regprocedure) as definicion", [FUNCION]);
      const definicion = rows[0]?.definicion ?? "";
      await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
      const cambiada = await estado(db);
      await assert.rejects(aplicar(db, MIGRACION), /no es la conocida/);
      assert.deepEqual(await estado(db), cambiada);
      await db.exec(definicion);
      assert.deepEqual(await estado(db), antes);
    });

    await check("la migracion se aplica y se puede repetir", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    await check("tambien se aplica si el texto llega con saltos de linea de Windows", async () => {
      const una = await estado(db);
      await db.exec((await leerDelRepo(MIGRACION)).replaceAll("\n", "\r\n"));
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    await prueba("de seguridad infantil se guardan 60 por hora, todos en la cola critica, y el siguiente responde 429", async () => {
      for (let i = 0; i < 3; i++) await reportar(ana, INFANTIL, POR_HORA_INFANTIL / 3);
      assert.deepEqual([await guardados("reports"), await guardados("critical_reports")], [POR_HORA_INFANTIL, POR_HORA_INFANTIL]);
      await noCabe(ana, INFANTIL);
      await reportar(beto, INFANTIL);
      assert.equal(await guardados("critical_reports"), POR_HORA_INFANTIL + 1, "el tope es de cada cuenta");
    });

    await prueba("cuenta la ultima hora, y tambien los que el equipo ya cerro", async () => {
      await reportar(ana, INFANTIL, POR_HORA_INFANTIL);
      await db.query("update public.reports set status = 'dismissed' where reporter_id = $1", [ana]);
      await envejecer(ana, 59);
      await noCabe(ana, INFANTIL);
      await envejecer(ana, 61);
      await reportar(ana, INFANTIL);
    });

    await prueba("los demas motivos siguen en 10, y ningun grupo gasta el cupo del otro", async () => {
      await reportar(ana, "spam", POR_HORA);
      await noCabe(ana, "spam");
      await noCabe(ana, "harassment");
      await reportar(ana, INFANTIL, POR_HORA_INFANTIL);
      await noCabe(ana, INFANTIL);

      await reportar(beto, INFANTIL, POR_HORA_INFANTIL);
      await reportar(beto, "spam", POR_HORA);
      await noCabe(beto, "spam");
    });

    await prueba("los de una cuenta se cuentan uno detras de otro, sean del grupo que sean", async () => {
      assert.equal(await llaveTomada(ana), false);
      await reportar(ana, INFANTIL);
      await reportar(beto, "spam");
      assert.deepEqual([await llaveTomada(ana), await llaveTomada(beto)], [true, true]);
      const { rows } = await db.query<{ cuerpo: string }>("select prosrc as cuerpo from pg_proc where oid = $1::regprocedure", [FUNCION]);
      const cuerpo = rows[0]?.cuerpo ?? "";
      const llave = cuerpo.indexOf("pg_advisory_xact_lock(");
      assert.ok(llave > 0 && cuerpo.indexOf("FROM public.reports") > llave, "se cuenta despues de tomar la llave");
    });

    await prueba("a nombre de otra persona lo rechaza la politica, sin decir cuantos lleva", async () => {
      await reportar(beto, "spam", POR_HORA);
      const deBeto = await envio(beto, "spam", 1);
      await comoUsuario(db, ana, () => rechaza(db, REPORTAR, deBeto, "42501", /row-level security/));
    });

    await prueba("un envio de varias filas entra entero o no entra", async () => {
      await noCabe(ana, INFANTIL, POR_HORA_INFANTIL + 1);
      assert.equal(await guardados("reports"), 0);
      await reportar(ana, INFANTIL, POR_HORA_INFANTIL);
    });

    await prueba("lo que escribe el servidor sin la sesion de nadie no pasa por estos topes", async () => {
      for (let i = 0; i < POR_HORA_INFANTIL + 1; i++) await nuevoReporte(db, ana, "listing", randomUUID(), { motivo: INFANTIL });
      assert.equal(await guardados("reports"), POR_HORA_INFANTIL + 1);
    });

    await check("solo cambia el cuerpo de esa funcion y lo que dice de si misma", async () => {
      const ahora = await estado(db);
      assert.deepEqual(ahora.permisos, antes.permisos);
      const previas = new Map(antes.funciones.map((f) => [f.firma, f]));
      const distintas = ahora.funciones.filter((f) => JSON.stringify(previas.get(f.firma)) !== JSON.stringify(f));
      assert.deepEqual(distintas.map((f) => f.firma), [FUNCION]);
      assert.equal(ahora.funciones.length, antes.funciones.length);
      const sinCuerpo = (f?: (typeof distintas)[number]) => ({ ...f, cuerpo: "", nota: "" });
      assert.deepEqual(sinCuerpo(distintas[0]), sinCuerpo(previas.get(FUNCION)));
      assert.match(distintas[0]?.nota ?? "", /hasta 10 .* hasta 60 /);
    });

    await check("la reversion se niega si una migracion posterior cambio la funcion", async () => {
      const { rows } = await db.query<{ definicion: string }>("select pg_get_functiondef($1::regprocedure) as definicion", [FUNCION]);
      const definicion = rows[0]?.definicion ?? "";
      await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
      const cambiada = await estado(db);
      await assert.rejects(revertir(db, REVERSION), /cambio despues de esta migracion/);
      assert.deepEqual(await estado(db), cambiada);
      await db.exec(definicion);
    });

    await check("la reversion deja todo como estaba, se puede repetir y se puede volver a aplicar", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await aplicar(db, MIGRACION);
      await deshaciendo(db, () => noCabe(ana, INFANTIL, POR_HORA_INFANTIL + 1));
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
