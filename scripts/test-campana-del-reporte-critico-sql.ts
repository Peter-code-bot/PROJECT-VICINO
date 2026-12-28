// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231006800_campana_del_reporte_critico: un reporte de la cola critica le deja un aviso en la campana a cada
// admin y a nadie mas, uno mientras no lo lea, sin decir de que se trata y sin sonar en el telefono. Y que un aviso que falla no
// detiene el reporte, ni lo que oculta, ni su fila en la cola, ni el correo.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones (lib/pglite-reportes.ts). Cada comprobacion corre en
// una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-campana-del-reporte-critico-sql.ts
import assert from "node:assert/strict";
import { getNotificationHref } from "../apps/web/lib/notificaciones/destino";
import { AVISOS_DE_LA_CAMPANA } from "../supabase/functions/send-push/avisos.ts";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, nuevoProducto, rechaza, revertir } from "./lib/pglite-moderacion";
import { correos, crearBaseDeReportes } from "./lib/pglite-reportes";

const NOMBRE = "20261231006800_campana_del_reporte_critico";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FUNCION = "vicino_guard.avisa_reporte_critico()";
const DISPARADOR = "trg_critical_reports_avisa_en_campana";
const TIPO = "moderacion_urgente";

/** Las que van antes, en su orden. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
  "20261222160000_reportes_comprobados",
  "20261222170000_restauracion_y_resenas",
  "20261222230000_reportes_ritmo_por_motivo",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason)
  values ($1, 'listing', $2, $3::public.report_reason) returning id`;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const [admin, otraAdmin, equipo, ana, beto, caro] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    // Con los dos roles sigue siendo una persona.
    for (const rol of ["admin", "moderator"] as const) await darRol(db, admin, rol);
    await darRol(db, otraAdmin, "admin");
    await darRol(db, equipo, "moderator");

    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    /** Alguien reporta desde su sesion una publicacion de Ana. Devuelve lo que ve. */
    const reportar = async (quien: string, motivo = "child_safety") => {
      const producto = await nuevoProducto(db, ana);
      const { rows } = await comoUsuario(db, quien, () => db.query<{ id: string }>(REPORTAR, [quien, producto, motivo]));
      return { producto, vio: rows.map((fila) => Object.keys(fila)), id: rows[0]?.id ?? "" };
    };
    const avisos = async () =>
      (await db.query<Record<string, unknown>>(
        "select user_id, tipo, titulo, mensaje, data, leida from public.notifications order by user_id")).rows;
    const avisados = async () => (await avisos()).map((aviso) => aviso.user_id);
    const LAS_DOS = [admin, otraAdmin].sort();
    const leer = (quien: string) =>
      comoUsuario(db, quien, () => db.query("update public.notifications set leida = true where user_id = $1", [quien]));

    for (const previa of PREVIAS) await aplicar(db, previa);
    const antes = await estado(db);

    await check("si ya hay otra funcion con ese nombre, se niega y no deja nada a medias", async () => {
      await db.exec(`create function ${FUNCION} returns trigger language plpgsql as $f$ begin return null; end $f$`);
      const cambiada = await estado(db);
      await assert.rejects(aplicar(db, MIGRACION), /no es el revisado/);
      assert.deepEqual(await estado(db), cambiada);
      await db.exec(`drop function ${FUNCION}`);
      assert.deepEqual(await estado(db), antes);
    });

    await check("se aplica, se puede repetir, tambien con saltos de linea de Windows, y solo agrega lo suyo", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      await db.exec((await leerDelRepo(MIGRACION)).replaceAll("\n", "\r\n"));
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
      assert.deepEqual(una.funciones.filter((f) => f.firma !== FUNCION), antes.funciones);
      const nuevos = una.permisos.filter((linea) => !antes.permisos.includes(linea));
      assert.equal(nuevos.length, 1);
      assert.match(nuevos[0] ?? "", new RegExp(`^disparador critical_reports .*${DISPARADOR} AFTER INSERT`));
      assert.equal(una.permisos.length, antes.permisos.length + 1, "no quita ninguno");
    });

    await prueba("le llega uno a cada admin, y ni a quien solo modera, ni a quien reporto, ni a la persona reportada", async () => {
      await reportar(beto);
      assert.deepEqual(await avisados(), LAS_DOS);
      for (const quien of [equipo, beto, ana]) {
        const { rows } = await comoUsuario(db, quien, () => db.query("select id from public.notifications"));
        assert.equal(rows.length, 0);
      }
      const { rows } = await comoUsuario(db, admin, () => db.query("select id from public.notifications"));
      assert.equal(rows.length, 1, "cada admin ve el suyo");
    });

    await prueba("no dice de que se trata ni guarda ningun id, abre la cola critica y no suena en el telefono", async () => {
      const { id, producto } = await reportar(beto);
      const [aviso] = await avisos();
      assert.deepEqual({ ...aviso, user_id: "" }, {
        user_id: "", tipo: TIPO, titulo: "Hay algo urgente por revisar", mensaje: "Ábrelo para ver qué es y qué hacer.", data: {}, leida: false,
      });
      const escrito = JSON.stringify({ ...aviso, user_id: "" });
      for (const dato of [id, producto, beto, ana]) assert.ok(!escrito.includes(dato));
      assert.doesNotMatch(escrito, /infantil|menor|niñ|child|csam|report/i);
      assert.equal(getNotificationHref(TIPO, aviso?.data as Record<string, unknown>), "/admin/moderation/critical");
      // La lista de los que suenan; test-avisos-al-telefono-sql.ts comprueba que el disparador del telefono tenga la misma.
      const suenan = [...AVISOS_DE_LA_CAMPANA.keys()];
      assert.ok(suenan.includes("recordatorio_cita_1h"));
      // Tampoco suena el que le llega a quien reporto cuando se cierra su reporte (admin/moderation/actions.ts).
      for (const callado of [TIPO, "reporte_revisado"]) assert.ok(!suenan.includes(callado), callado);
    });

    await prueba("un reporte por otro motivo no avisa", async () => {
      await reportar(beto, "spam");
      assert.deepEqual(await avisados(), []);
    });

    await prueba("con uno sin leer basta; leido, el siguiente vuelve a avisar solo a esa persona", async () => {
      await reportar(beto);
      await reportar(caro);
      assert.deepEqual(await avisados(), LAS_DOS);
      await leer(admin);
      await reportar(beto);
      assert.deepEqual(await avisados(), [...LAS_DOS, admin].sort());
      // leida admite NULL, y la campana lo cuenta como sin leer.
      await db.query("update public.notifications set leida = null where leida is false");
      await reportar(caro);
      assert.equal((await avisados()).length, 3);
    });

    await prueba("otro aviso sin leer no lo tapa", async () => {
      await db.query("insert into public.notifications (user_id, tipo, titulo, mensaje) values ($1, 'message', 'x', 'x')", [admin]);
      await reportar(beto);
      assert.equal((await avisos()).filter((aviso) => aviso.tipo === TIPO).length, 2);
    });

    /** El reporte se guardo entero: el, su fila en la cola, lo que oculta y su correo. */
    const quedoEntero = async ({ id, producto, vio }: Awaited<ReturnType<typeof reportar>>) => {
      assert.deepEqual(vio, [["id"]], "quien reporta ve lo de siempre");
      const { rows } = await db.query<{ estado: string; cola: number; oculto: boolean }>(
        `select r.status::text as estado, (select count(*)::int from public.critical_reports c where c.report_id = r.id) as cola,
                (select p.is_hidden from public.products_services p where p.id = $2) as oculto
           from public.reports r where r.id = $1`, [id, producto]);
      assert.deepEqual(rows, [{ estado: "pending", cola: 1, oculto: true }]);
      assert.ok((await correos(db)).includes(id));
    };

    await prueba("si el aviso de una falla, le llega a la otra y el reporte queda entero", async () => {
      await db.exec(`
        create function public.falla() returns trigger language plpgsql as $f$ begin raise exception 'fallo simulado'; end $f$;
        create trigger falla before insert on public.notifications for each row when (new.user_id = '${LAS_DOS[0]}')
          execute function public.falla();`);
      await quedoEntero(await reportar(beto));
      assert.deepEqual(await avisados(), [LAS_DOS[1]]);
    });

    await prueba("si no se puede avisar a nadie, o ni siquiera saber quien es admin, el reporte queda entero", async () => {
      await db.exec("savepoint sin_campana; alter table public.notifications rename to otra_cosa");
      await quedoEntero(await reportar(beto));
      await db.exec("rollback to savepoint sin_campana; alter table public.user_roles rename column role to otro_nombre");
      await db.query("reset role");
      const producto = await nuevoProducto(db, ana);
      const { rows } = await db.query<{ id: string }>(REPORTAR, [beto, producto, "child_safety"]);
      await quedoEntero({ id: rows[0]?.id ?? "", producto, vio: [["id"]] });
      assert.deepEqual(await avisados(), []);
    });

    await prueba("sin ningun admin, tampoco se detiene", async () => {
      await db.query("delete from public.user_roles where role = 'admin'");
      await quedoEntero(await reportar(beto));
      assert.deepEqual(await avisados(), []);
    });

    await prueba("nadie la puede llamar por su cuenta", async () => {
      for (const quien of [beto, equipo, admin]) {
        await comoUsuario(db, quien, () => rechaza(db, `select ${FUNCION}`, [], "42501", /permission denied/));
      }
    });

    await check("la reversion se niega si la funcion cambio despues", async () => {
      const { rows } = await db.query<{ definicion: string }>("select pg_get_functiondef($1::regprocedure) as definicion", [FUNCION]);
      const definicion = rows[0]?.definicion ?? "";
      await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
      const cambiada = await estado(db);
      await assert.rejects(revertir(db, REVERSION), /no es el que dejó la migración/);
      assert.deepEqual(await estado(db), cambiada);
      await db.exec(definicion);
    });

    await check("la reversion deja todo como estaba, se puede repetir y se puede volver a aplicar", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await deshaciendo(db, async () => {
        await quedoEntero(await reportar(beto));
        assert.deepEqual(await avisados(), []);
      });
      await aplicar(db, MIGRACION);
      await deshaciendo(db, async () => {
        await reportar(beto);
        assert.deepEqual(await avisados(), LAS_DOS);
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
