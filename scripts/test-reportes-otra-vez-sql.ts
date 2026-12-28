// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba tres migraciones de moderacion:
//   20261229001100: para ocultar solo cuentan los reportes de despues de la ultima vez que el equipo lo restauro.
//   20261229001200: un reporte se decide una vez; quien llega despues no cambia nada. Restaurar y desestimar van juntos.
//   20261231001800: sin el indice que cuenta tambien los cerrados, se puede volver a reportar algo cuyo reporte ya se cerro.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones (lib/pglite-reportes.ts). Cada comprobacion
// corre en una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-reportes-otra-vez-sql.ts
import assert from "node:assert/strict";
import { comoUsuario, darRol, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearMarcador, deshaciendo, estado, leerDelRepo, nuevaPublicacion, nuevaResena, nuevoEvento,
  nuevoMensaje, nuevoProducto, nuevoReporte, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { crearBaseDeReportes } from "./lib/pglite-reportes";
import { bloque } from "./lib/probar-migracion";
import { RECHAZOS_DE_REPORTE } from "../apps/web/lib/moderation/rechazos-de-reporte";

const CUENTA = "20261229001100_ocultar_cuenta_desde_la_restauracion";
const UNA_VEZ = "20261229001200_un_reporte_se_decide_una_vez";
const MIGRACIONES = [CUENTA, UNA_VEZ].map((nombre) => `supabase/migrations/${nombre}.sql`);
const REVERSIONES = [UNA_VEZ, CUENTA].map((nombre) => `docs/rollback/${nombre}_rollback.sql`);
const CAMBIAN = [
  "public.auto_hide_on_threshold()",
  "public.moderate_resolve_report_atomic(uuid,text,boolean,text)",
  "vicino_guard.hilo_pasa_sus_reportes()",
  "vicino_guard.reporte_oculta_evento()",
];
const NUEVAS = ["public.moderate_restore_report_atomic(uuid,boolean)", "vicino_guard.ultima_restauracion(text,uuid)"];

/** Las que van antes, en su orden. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221204500_baja_conserva_reportes",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
  "20261222160000_reportes_comprobados",
  "20261222170000_restauracion_y_resenas",
  "20261222230000_reportes_ritmo_por_motivo",
  "20261223150000_seguridad_infantil_lo_decide_un_admin",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

/** Quita el indice de 20261222170000: es el paso que deja volver a reportar lo ya cerrado. */
const SIN_EL_DE_ANTES = "supabase/migrations/20261231001800_un_reporte_cerrado_no_impide_otro.sql";
const CON_EL_DE_ANTES = "docs/rollback/20261231001800_un_reporte_cerrado_no_impide_otro_rollback.sql";

const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, $3, null)";
const RESTAURAR = "select public.moderate_restore_report_atomic($1, $2)";
const REPORTAR = "insert into public.reports (reporter_id, target_type, target_id, reason) values ($1, $2::public.report_target_type, $3, $4::public.report_reason)";
const YA_DECIDIDO = /^reporte ya decidido$/;

/** Tipo en reports: tabla y columna de la marca. */
const TIPOS = {
  listing: ["products_services", "is_hidden"],
  review: ["reviews", "is_hidden"],
  message: ["messages", "is_hidden"],
  community_post: ["community_posts", "is_hidden"],
  community_event: ["community_events", "oculto_por_moderacion"],
} as const;
type Tipo = keyof typeof TIPOS;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const [admin, equipo] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");
    await darRol(db, equipo, "moderator");
    const [ana, beto, caro, dani, eva, fito] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    const comunidad = await nuevaComunidad(db, ana);
    for (const quien of [beto, caro, dani, eva, fito]) await nuevoMiembro(db, comunidad, quien);

    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const cerrar = (quien: string, reporte: string, como: "resolved" | "dismissed", ocultar = false) =>
      comoUsuario(db, quien, () => db.query(CERRAR, [reporte, como, ocultar]));
    const restaurar = (quien: string, reporte: string, desestimar: boolean) =>
      comoUsuario(db, quien, () => db.query(RESTAURAR, [reporte, desestimar]));
    const reporteDe = async (id: string) =>
      (await db.query<{ estado: string; por: string | null }>(
        "select status::text as estado, reviewed_by as por from public.reports where id = $1", [id])).rows[0];
    const oculto = async (tipo: Tipo, id: string) => {
      const [tabla, columna] = TIPOS[tipo];
      return (await db.query<{ o: boolean }>(`select ${columna} as o from public.${tabla} where id = $1`, [id])).rows[0]?.o;
    };
    /** Una transaccion tiene una sola hora: lo que ya paso se manda una hora atras. */
    const pasaUnaHora = () => db.exec(`
      alter table public.audit_log disable trigger user;
      update public.audit_log set created_at = created_at - interval '1 hour' where true;
      alter table public.audit_log enable trigger user;
      update public.reports set created_at = created_at - interval '1 hour' where true;`);
    const unoDeCada = async (): Promise<Array<[Tipo, string]>> => [
      ["listing", await nuevoProducto(db, ana)],
      ["review", await nuevaResena(db, ana, beto)],
      ["community_post", await nuevaPublicacion(db, comunidad, ana)],
      ["community_event", (await nuevoEvento(db, ana, comunidad)).id],
    ];

    for (const previa of PREVIAS) await aplicar(db, previa);
    const antes = await estado(db);

    await check("si una funcion que cambia no es la conocida, se niega y no deja nada a medias", async () => {
      for (const firma of CAMBIAN) {
        const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma]);
        const definicion = rows[0]?.d ?? "";
        await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
        const cambiada = await estado(db);
        const migracion = MIGRACIONES[firma.includes("resolve") ? 1 : 0] ?? "";
        await assert.rejects(aplicar(db, migracion), /FRENO/, firma);
        assert.deepEqual(await estado(db), cambiada);
        await db.exec(definicion);
      }
      assert.deepEqual(await estado(db), antes);
    });

    await check("se aplican y se pueden repetir, tambien con saltos de linea de Windows", async () => {
      for (const migracion of MIGRACIONES) await aplicar(db, migracion);
      const una = await estado(db);
      for (const migracion of MIGRACIONES) {
        await aplicar(db, migracion);
        await deshaciendo(db, async () => { await db.exec((await leerDelRepo(migracion)).replaceAll("\n", "\r\n")); });
      }
      assert.deepEqual(await estado(db), una);
      const previas = new Map(antes.funciones.map((f) => [f.firma, JSON.stringify(f)]));
      const distintas = una.funciones.filter((f) => previas.get(f.firma) !== JSON.stringify(f)).map((f) => f.firma);
      assert.deepEqual(distintas.sort(), [...CAMBIAN, ...NUEVAS].sort());
      assert.deepEqual(una.permisos, antes.permisos);
    });

    // --- Ocultar solo ---

    await prueba("a los 3 reportes se sigue ocultando solo, de cada tipo", async () => {
      for (const [tipo, id] of await unoDeCada()) {
        for (const quien of [caro, dani]) await nuevoReporte(db, quien, tipo, id);
        assert.equal(await oculto(tipo, id), false, tipo);
        await nuevoReporte(db, eva, tipo, id);
        assert.equal(await oculto(tipo, id), true, tipo);
      }
    });

    for (const desestimar of [true, false]) {
      await prueba(`restaurado${desestimar ? " y desestimado uno" : ""}, los que ya se vieron no cuentan: hacen falta 3 nuevos`, async () => {
        for (const [tipo, id] of await unoDeCada()) {
          const vistos = [];
          for (const quien of [caro, dani, eva]) vistos.push(await nuevoReporte(db, quien, tipo, id));
          await restaurar(equipo, vistos[0] ?? "", desestimar);
          assert.equal(await oculto(tipo, id), false, tipo);
          await pasaUnaHora();

          const [otro, otra, mas] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
          for (const quien of [otro, otra]) {
            await nuevoReporte(db, quien, tipo, id);
            assert.equal(await oculto(tipo, id), false, `${tipo}: con los vistos no se vuelve a ocultar`);
          }
          assert.equal((await reporteDe(vistos[1] ?? ""))?.estado, "pending", "los vistos siguen en su cola");
          await nuevoReporte(db, mas, tipo, id);
          assert.equal(await oculto(tipo, id), true, `${tipo}: 3 nuevos si lo ocultan`);
        }
      });
    }

    await prueba("un evento y su hilo cuentan como uno, tambien al borrar el hilo", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      const vistos = [];
      for (const quien of [caro, dani, eva]) vistos.push(await nuevoReporte(db, quien, "community_post", evento.hilo));
      await restaurar(equipo, vistos[0] ?? "", false);
      await pasaUnaHora();
      await db.query("delete from public.community_posts where id = $1", [evento.hilo]);
      const { rows } = await db.query("select 1 from public.reports where target_id = $1", [evento.id]);
      assert.equal(rows.length, 3, "los reportes pasaron al evento");
      assert.equal(await oculto("community_event", evento.id), false);
    });

    await prueba("uno de seguridad infantil sigue ocultando al primero, aunque se haya restaurado antes", async () => {
      const id = await nuevoProducto(db, ana);
      await restaurar(admin, await nuevoReporte(db, beto, "listing", id, { motivo: "child_safety" }), true);
      await pasaUnaHora();
      await nuevoReporte(db, caro, "listing", id, { motivo: "child_safety" });
      assert.equal(await oculto("listing", id), true);
    });

    // --- Una sola decision ---

    await prueba("lo que ya decidio una persona, la segunda no lo cambia: ni el reporte, ni lo reportado, ni la bitacora", async () => {
      const segundas: Array<[string, unknown[]]> = [
        [CERRAR, ["resolved", false]], [CERRAR, ["resolved", true]], [CERRAR, ["dismissed", false]],
        [RESTAURAR, [false]], [RESTAURAR, [true]],
      ];
      for (const [como, ocultar] of [["resolved", true], ["resolved", false], ["dismissed", false]] as const) {
        for (const [tipo, id] of await unoDeCada()) {
          const reporte = await nuevoReporte(db, caro, tipo, id);
          await cerrar(equipo, reporte, como, ocultar);
          const foto = async () => [await reporteDe(reporte), await oculto(tipo, id), await bitacora(db)];
          const decidido = await foto();
          for (const [sql, datos] of segundas) {
            await comoUsuario(db, admin, () => rechaza(db, sql, [reporte, ...datos], "PT409", YA_DECIDIDO));
          }
          assert.deepEqual(await foto(), decidido, `${tipo} ${como}`);
          assert.deepEqual(decidido.slice(0, 2), [{ estado: como, por: equipo }, ocultar]);
        }
      }
    });

    await prueba("uno en revision sigue abierto y se decide", async () => {
      const reporte = await nuevoReporte(db, beto, "listing", await nuevoProducto(db, ana), { estado: "reviewed" });
      await cerrar(equipo, reporte, "resolved");
      assert.deepEqual(await reporteDe(reporte), { estado: "resolved", por: equipo });
    });

    await prueba("restaurar desde el reporte lo devuelve, lo deja abierto o lo desestima, y lo anota", async () => {
      const mensaje: [Tipo, string] = ["message", (await nuevoMensaje(db, ana, caro)).id];
      for (const [tipo, id] of [...(await unoDeCada()), mensaje]) {
        const [tabla, columna] = TIPOS[tipo];
        const reporte = await nuevoReporte(db, caro, tipo, id);
        await db.query(`update public.${tabla} set ${columna} = true where id = $1`, [id]);
        await restaurar(equipo, reporte, false);
        assert.deepEqual([await oculto(tipo, id), (await reporteDe(reporte))?.estado], [false, "pending"], tipo);
        await restaurar(equipo, reporte, true);
        assert.deepEqual([await oculto(tipo, id), await reporteDe(reporte)], [false, { estado: "dismissed", por: equipo }], tipo);
        const anotado = (await bitacora(db)).filter((fila) => fila.target_id === id || fila.target_id === reporte).map((fila) => fila.action);
        assert.equal(anotado.filter((accion) => accion.startsWith("unhide_")).length, 2, tipo);
        assert.equal(anotado.filter((accion) => accion === "dismiss_report").length, 1, tipo);
      }
    });

    await prueba("restaurar desde el reporte conserva las reglas del equipo", async () => {
      const deAna = await nuevoProducto(db, ana);
      const infantil = await nuevoReporte(db, beto, "listing", deAna, { motivo: "child_safety" });
      await comoUsuario(db, equipo, () => rechaza(db, RESTAURAR, [infantil, true], "42501", /seguridad infantil/));
      assert.deepEqual([await oculto("listing", deAna), (await reporteDe(infantil))?.estado], [true, "pending"]);

      const propio = await nuevoReporte(db, beto, "listing", await nuevoProducto(db, admin));
      await comoUsuario(db, admin, () => rechaza(db, RESTAURAR, [propio, false], "42501", /contenido propio/));
      await comoUsuario(db, ana, () => rechaza(db, RESTAURAR, [infantil, false], "42501", /requiere admin o moderator/));
      const cuenta = await nuevoReporte(db, beto, "user", ana);
      await comoUsuario(db, admin, () => rechaza(db, RESTAURAR, [cuenta, false], "22023", /no soportado/));
      await comoUsuario(db, admin, () => rechaza(db, RESTAURAR, ["00000000-0000-4000-8000-000000000000", false], "P0002", /no encontrado/));
    });

    await check("nadie sin sesion restaura, y la que lee la bitacora no la ejecuta ninguna sesion", async () => {
      const { rows } = await db.query(
        `select f, rol from unnest($1::text[]) as f, unnest(array['anon', 'authenticated', 'service_role']) as rol
          where has_function_privilege(rol, f, 'EXECUTE') order by 1, 2`, [NUEVAS]);
      assert.deepEqual(rows, [{ f: NUEVAS[0], rol: "authenticated" }, { f: NUEVAS[0], rol: "service_role" }]);
    });

    // --- Volver a reportar ---

    const otraVez = (quien: string, tipo: string, id: string, motivo: string) =>
      comoUsuario(db, quien, () => db.query(REPORTAR, [quien, tipo, id, motivo]));
    const abiertos = async (id: string) => (await db.query(
      "select reason::text as motivo from public.reports where target_id = $1 and status in ('pending', 'reviewed') order by 1", [id])).rows;
    const REPETIDO = RECHAZOS_DE_REPORTE["23505"]?.enLaBase ?? /falta/;

    await prueba("mientras el reporte siga abierto, uno solo por persona, y la app lo reconoce", async () => {
      for (const quitar of [false, true]) {
        if (quitar) await db.exec(await leerDelRepo(SIN_EL_DE_ANTES));
        const id = await nuevoProducto(db, ana);
        await otraVez(beto, "listing", id, "spam");
        await comoUsuario(db, beto, () => rechaza(db, REPORTAR, [beto, "listing", id, "fraud_or_scam"], "23505", REPETIDO));
        await otraVez(beto, "listing", id, "child_safety");
        await comoUsuario(db, beto, () => rechaza(db, REPORTAR, [beto, "listing", id, "child_safety"], "23505", REPETIDO));
        assert.equal((await abiertos(id)).length, 2);
      }
    });

    await prueba("con el reporte ya cerrado, sin el indice de antes entra uno nuevo y llega a la cola", async () => {
      await db.exec(await leerDelRepo(SIN_EL_DE_ANTES));
      const producto = await nuevoProducto(db, ana);
      for (const [tipo, id] of [["user", ana], ["listing", producto]] as const) {
        for (const como of ["resolved", "dismissed"] as const) {
          await otraVez(beto, tipo, id, "spam");
          const { rows } = await db.query<{ id: string }>(
            "select id from public.reports where target_id = $1 and status = 'pending'", [id]);
          await cerrar(equipo, rows[0]?.id ?? "", como);
        }
        await otraVez(beto, tipo, id, "fraud_or_scam");
        assert.deepEqual(await abiertos(id), [{ motivo: "fraud_or_scam" }], tipo);
      }
      assert.equal(await oculto("listing", producto), false, "los cerrados de una persona no suman");
    });

    await check("las reversiones lo dejan como estaba, se pueden repetir y las migraciones vuelven a entrar", async () => {
      const puesta = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        for (const reversion of REVERSIONES) await revertir(db, reversion);
        assert.deepEqual(await estado(db), antes);
      }
      for (const migracion of MIGRACIONES) await aplicar(db, migracion);
      assert.deepEqual(await estado(db), puesta);
    });

    const unicos = async () => (await db.query<{ nombre: string }>(
      "select relname as nombre from pg_index join pg_class on oid = indexrelid where indrelid = 'public.reports'::regclass and indisunique order by 1",
    )).rows.map((fila) => fila.nombre);

    await check("el de antes no se quita si falta el nuevo; su reversion lo devuelve, menos si alguien ya reporto dos veces lo mismo", async () => {
      const [puestos, puesta] = [await unicos(), await estado(db)];
      await deshaciendo(db, async () => {
        await db.exec("drop index public.reports_reporter_target_abierto_unique");
        await assert.rejects(db.exec(await leerDelRepo(SIN_EL_DE_ANTES)), /no se quita el viejo/);
      });
      for (let vez = 0; vez < 2; vez++) await aplicar(db, SIN_EL_DE_ANTES);
      assert.deepEqual(await unicos(), puestos.filter((nombre) => nombre !== "reports_reporter_target_child_safety_unique"));
      await deshaciendo(db, async () => {
        const id = await nuevoProducto(db, ana);
        for (let vez = 0; vez < 2; vez++) {
          await otraVez(beto, "listing", id, "spam");
          const { rows } = await db.query<{ id: string }>("select id from public.reports where target_id = $1 and status = 'pending'", [id]);
          await cerrar(equipo, rows[0]?.id ?? "", "dismissed");
        }
        await assert.rejects(db.exec(await bloque(CON_EL_DE_ANTES, "guarda")), /ya hay reportes repetidos/);
      });
      for (let vez = 0; vez < 2; vez++) await revertir(db, CON_EL_DE_ANTES);
      assert.deepEqual([await unicos(), await estado(db)], [puestos, puesta]);
    });

    await check("sin el indice de antes, la reversion se niega: el nuevo es lo unico que evita los repetidos", async () => {
      await aplicar(db, SIN_EL_DE_ANTES);
      await assert.rejects(revertir(db, REVERSIONES[1] ?? ""), /FRENO/);
      const { rows } = await db.query("select 1 where to_regclass('public.reports_reporter_target_abierto_unique') is not null");
      assert.equal(rows.length, 1);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
