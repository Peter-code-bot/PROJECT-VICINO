// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231003300 y 20261231003400: reportar una comunidad entera y una solicitud. Se reportan como lo demas, pero
// ninguna se oculta sola; una persona del equipo oculta (y restaura) la comunidad, o cierra la solicitud, que ya no se abre.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones (lib/pglite-reportes.ts). Cada comprobacion corre
// en una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-reportar-comunidad-y-solicitud-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, darRol, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearMarcador, deshaciendo, estado, leerDelRepo, nuevoProducto, nuevoReporte, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { correos, crearBaseDeReportes } from "./lib/pglite-reportes";

const TIPOS_NUEVOS = "supabase/migrations/20261231003300_reports_tipos_comunidad_y_solicitud.sql";
const NOMBRE = "20261231003400_reportar_comunidad_y_solicitud";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const CAMBIAN = [
  "public.moderate_resolve_report_atomic(uuid,text,boolean,text)",
  "public.moderate_set_content_hidden(text,uuid,boolean)",
  "vicino_guard.contenido_es_de(uuid,text,uuid)",
  "vicino_guard.lo_decide_un_admin(text,uuid)",
  "vicino_guard.reporte_con_contenido()",
];
const NUEVA = "vicino_guard.solicitud_cerrada_por_el_equipo()";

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
  "20261223140000_publicacion_de_comunidad_al_eliminar",
  "20261229001100_ocultar_cuenta_desde_la_restauracion",
  "20261229001200_un_reporte_se_decide_una_vez",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

/** De purchase_requests, lo que miran la moderacion y sus permisos: su migracion la crea con PostGIS. */
const SOLICITUDES = `
  create type public.request_status as enum ('open', 'closed', 'expired');
  create table public.purchase_requests (
    id uuid primary key, buyer_id uuid not null references public.profiles (id) on delete cascade,
    title text not null, description text, status public.request_status not null default 'open');
  alter table public.purchase_requests enable row level security;
  grant select, update on public.purchase_requests to authenticated;
  create policy purchase_requests_select on public.purchase_requests for select using (buyer_id = auth.uid());
  create policy purchase_requests_update on public.purchase_requests for update
    using (buyer_id = auth.uid()) with check (buyer_id = auth.uid());`;

const REPORTAR = "insert into public.reports (reporter_id, target_type, target_id, reason) values ($1, $2::public.report_target_type, $3, $4::public.report_reason)";
const OCULTAR = "select public.moderate_set_content_hidden($1, $2, $3)";
const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, $3, null)";
const RESTAURAR = "select public.moderate_restore_report_atomic($1, $2)";
const PROPIO = /forbidden: contenido propio/;
const INFANTIL = /forbidden: reportado por seguridad infantil/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const [admin, equipo] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");
    await darRol(db, equipo, "moderator");
    const [ana, beto, caro, dani, eva] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    const comunidad = await nuevaComunidad(db, ana);
    await nuevoMiembro(db, comunidad, beto);

    await db.exec(SOLICITUDES);
    const nuevaSolicitud = async (de: string) => {
      const id = randomUUID();
      await db.query("insert into public.purchase_requests (id, buyer_id, title) values ($1, $2, 'Busco silla')", [id, de]);
      return id;
    };
    const solicitud = await nuevaSolicitud(ana);

    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const reportar = (quien: string, tipo: string, id: string, motivo = "spam") =>
      comoUsuario(db, quien, () => db.query(REPORTAR, [quien, tipo, id, motivo]));
    const noDeja = (quien: string, sql: string, parametros: unknown[], codigo: string, texto: RegExp) =>
      comoUsuario(db, quien, () => rechaza(db, sql, parametros, codigo, texto));
    const uno = async (sql: string, id: string) => Object.values((await db.query<Record<string, unknown>>(sql, [id])).rows[0] ?? {})[0];
    const oculta = (id = comunidad) => uno("select is_hidden from public.communities where id = $1", id);
    const comoVa = (id = solicitud) => uno("select status::text from public.purchase_requests where id = $1", id);
    const reporteDe = (id: string) => uno("select status::text from public.reports where id = $1", id);
    const criticos = async () => (await db.query<{ n: number }>("select count(*)::int as n from public.critical_reports")).rows[0]?.n;

    for (const previa of PREVIAS) await aplicar(db, previa);
    const antes = await estado(db);

    await check("sin los dos tipos nuevos se niega y no deja nada a medias", async () => {
      await assert.rejects(aplicar(db, MIGRACION), /FRENO: falta 20261231003300/);
      assert.deepEqual(await estado(db), antes);
    });

    await check("los tipos nuevos entran solos, se pueden repetir, y sin regla nadie reporta con ellos", async () => {
      await aplicar(db, TIPOS_NUEVOS);
      await aplicar(db, TIPOS_NUEVOS);
      assert.deepEqual((await estado(db)).funciones, antes.funciones);
      await deshaciendo(db, () => noDeja(caro, REPORTAR, [caro, "community", comunidad, "spam"], "22023", /target_type sin regla/));
    });
    const conTipos = await estado(db);

    await check("si una funcion que cambia no es la conocida, se niega y no deja nada a medias", async () => {
      for (const firma of CAMBIAN) {
        const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma]);
        const definicion = rows[0]?.d ?? "";
        await db.exec(definicion.replace(/\$function\$\n/, "$function$\n -- otra version\n"));
        const cambiada = await estado(db);
        await assert.rejects(aplicar(db, MIGRACION), /FRENO/, firma);
        assert.deepEqual(await estado(db), cambiada);
        await db.exec(definicion);
      }
      assert.deepEqual(await estado(db), conTipos);
    });

    await check("se aplica y se puede repetir, tambien con saltos de linea de Windows; solo cambia lo suyo", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      await deshaciendo(db, async () => { await db.exec((await leerDelRepo(MIGRACION)).replaceAll("\n", "\r\n")); });
      assert.deepEqual(await estado(db), una);
      const previas = new Map(antes.funciones.map((f) => [f.firma, JSON.stringify(f)]));
      const distintas = una.funciones.filter((f) => previas.get(f.firma) !== JSON.stringify(f)).map((f) => f.firma);
      assert.deepEqual(distintas.sort(), [...CAMBIAN, NUEVA].sort());
      assert.deepEqual(una.permisos.filter((linea) => !antes.permisos.includes(linea)).map((linea) => /trg_solicitud_cerrada_por_el_equipo/.test(linea) || linea), [true]);
      assert.deepEqual(antes.permisos.filter((linea) => !una.permisos.includes(linea)), []);
    });

    // --- Reportar ---

    await prueba("cualquiera con cuenta reporta una comunidad o una solicitud ajena, y al equipo le llega el correo", async () => {
      for (const [tipo, id] of [["community", comunidad], ["purchase_request", solicitud]] as const) {
        for (const quien of [beto, caro]) await reportar(quien, tipo, id);
      }
      assert.equal((await correos(db)).length, 4);
    });

    await prueba("nadie reporta lo suyo, ni a nombre de otra persona, ni lo que no existe", async () => {
      for (const [tipo, id] of [["community", comunidad], ["purchase_request", solicitud]] as const) {
        await noDeja(ana, REPORTAR, [ana, tipo, id, "spam"], "PT403", /tu propio contenido/);
        await noDeja(caro, REPORTAR, [beto, tipo, id, "spam"], "42501", /row-level security/);
        await noDeja(caro, REPORTAR, [caro, tipo, randomUUID(), "spam"], "PT404", /no existe/);
      }
      const archivada = await nuevaComunidad(db, ana, { archivada: true });
      await noDeja(caro, REPORTAR, [caro, "community", archivada, "spam"], "PT404", /no existe/);
    });

    await prueba("ninguna se oculta ni se cierra sola, por mas reportes que junte", async () => {
      for (const quien of [beto, caro, dani, eva]) {
        await reportar(quien, "community", comunidad);
        await reportar(quien, "purchase_request", solicitud);
      }
      assert.deepEqual([await oculta(), await comoVa()], [false, "open"]);
    });

    await prueba("por seguridad infantil van a la lista critica, y tampoco se ocultan solas", async () => {
      await reportar(caro, "community", comunidad, "child_safety");
      await reportar(caro, "purchase_request", solicitud, "child_safety");
      assert.equal(await criticos(), 2);
      assert.deepEqual([await oculta(), await comoVa()], [false, "open"]);
    });

    // --- Decidir ---

    await prueba("el equipo oculta la comunidad al resolver y la puede restaurar; queda anotado", async () => {
      const reporte = await nuevoReporte(db, caro, "community", comunidad);
      await comoUsuario(db, equipo, () => db.query(CERRAR, [reporte, "resolved", true]));
      assert.deepEqual([await oculta(), await reporteDe(reporte)], [true, "resolved"]);
      const otro = await nuevoReporte(db, dani, "community", comunidad);
      await comoUsuario(db, equipo, () => db.query(RESTAURAR, [otro, true]));
      assert.deepEqual([await oculta(), await reporteDe(otro)], [false, "dismissed"]);
      const anotado = (await bitacora(db)).filter((f) => f.target_type === "community").map((f) => [f.action, f.actor_id, f.target_id]);
      assert.deepEqual(anotado, [["hide_community", equipo, comunidad], ["unhide_community", equipo, comunidad]]);
    });

    await prueba("el equipo cierra la solicitud al resolver; queda anotado y nadie la vuelve a abrir", async () => {
      const reporte = await nuevoReporte(db, caro, "purchase_request", solicitud);
      await comoUsuario(db, equipo, () => db.query(CERRAR, [reporte, "resolved", true]));
      assert.deepEqual([await comoVa(), await reporteDe(reporte)], ["closed", "resolved"]);
      assert.deepEqual((await bitacora(db)).filter((f) => f.target_type === "purchase_request").map((f) => [f.action, f.actor_id, f.target_id]),
        [["close_request", equipo, solicitud]]);
      const abrir = "update public.purchase_requests set status = 'open' where id = $1";
      await noDeja(ana, abrir, [solicitud], "PT403", /equipo de VICINO/);
      await comoUsuario(db, ana, () => db.query("update public.purchase_requests set status = 'expired' where id = $1", [solicitud]));
      await noDeja(ana, abrir, [solicitud], "PT403", /equipo de VICINO/);
      await noDeja(equipo, OCULTAR, ["purchase_request", solicitud, false], "22023", /no se vuelve a abrir/);
      const otro = await nuevoReporte(db, dani, "purchase_request", solicitud);
      await noDeja(equipo, RESTAURAR, [otro, false], "22023", /no se vuelve a abrir/);
      // La que cerro quien la hizo sigue como siempre.
      const suya = await nuevaSolicitud(ana);
      for (const como of ["closed", "open"]) {
        await comoUsuario(db, ana, () => db.query("update public.purchase_requests set status = $2::public.request_status where id = $1", [suya, como]));
        assert.equal(await comoVa(suya), como);
      }
    });

    await prueba("quien dirige la comunidad o hizo la solicitud no decide sobre ella, aunque sea del equipo", async () => {
      const suya = await nuevaSolicitud(equipo);
      const mia = await nuevaComunidad(db, equipo);
      const ajena = await nuevaComunidad(db, ana);
      await nuevoMiembro(db, ajena, equipo, "moderator");
      for (const [tipo, id] of [["purchase_request", suya], ["community", mia], ["community", ajena]] as const) {
        const reporte = await nuevoReporte(db, caro, tipo, id);
        await noDeja(equipo, OCULTAR, [tipo, id, true], "42501", PROPIO);
        await noDeja(equipo, CERRAR, [reporte, "dismissed", false], "42501", PROPIO);
      }
      // Ser miembro sin mando no lo impide, ni haberlo tenido.
      const comun = await nuevaComunidad(db, ana);
      await nuevoMiembro(db, comun, equipo);
      await comoUsuario(db, equipo, () => db.query(OCULTAR, ["community", comun, true]));
      await db.query("update public.community_members set left_at = now() where community_id = $1 and user_id = $2", [ajena, equipo]);
      await comoUsuario(db, equipo, () => db.query(OCULTAR, ["community", ajena, true]));
      assert.deepEqual([await oculta(comun), await oculta(ajena)], [true, true]);
    });

    await prueba("sin rol del equipo no se oculta ni se cierra nada", async () => {
      for (const [tipo, id] of [["community", comunidad], ["purchase_request", solicitud]] as const) {
        const reporte = await nuevoReporte(db, dani, tipo, id);
        await noDeja(caro, OCULTAR, [tipo, id, true], "42501", /requiere admin o moderator/);
        await noDeja(caro, CERRAR, [reporte, "resolved", true], "42501", /requiere admin o moderator/);
      }
      await noDeja(equipo, OCULTAR, ["community", randomUUID(), true], "P0002", /no encontrado/);
      await noDeja(equipo, OCULTAR, ["purchase_request", randomUUID(), true], "P0002", /no encontrado/);
    });

    await prueba("lo de seguridad infantil lo oculta o cierra el equipo, pero solo un admin lo restaura o cierra su reporte despues", async () => {
      const infantil = { motivo: "child_safety" };
      const [uno_, dos] = [await nuevoReporte(db, caro, "community", comunidad, infantil), await nuevoReporte(db, dani, "community", comunidad)];
      await comoUsuario(db, equipo, () => db.query(CERRAR, [dos, "resolved", true]));
      await noDeja(equipo, OCULTAR, ["community", comunidad, false], "42501", INFANTIL);
      await noDeja(equipo, CERRAR, [uno_, "dismissed", false], "42501", INFANTIL);
      await comoUsuario(db, admin, () => db.query(RESTAURAR, [uno_, true]));
      assert.equal(await oculta(), false);

      const [tres, cuatro] = [
        await nuevoReporte(db, caro, "purchase_request", solicitud, infantil), await nuevoReporte(db, dani, "purchase_request", solicitud),
      ];
      await comoUsuario(db, equipo, () => db.query(CERRAR, [cuatro, "resolved", true]));
      await noDeja(equipo, CERRAR, [tres, "dismissed", false], "42501", INFANTIL);
      await comoUsuario(db, admin, () => db.query(CERRAR, [tres, "resolved", false]));
      assert.equal(await reporteDe(tres), "resolved");
    });

    await prueba("si la persona se da de baja, el reporte de su solicitud o de su comunidad se conserva y se puede cerrar", async () => {
      const suya = await nuevaSolicitud(dani);
      const reporte = await nuevoReporte(db, caro, "purchase_request", suya);
      await db.query("delete from public.purchase_requests where id = $1", [suya]);
      await comoUsuario(db, equipo, () => db.query(CERRAR, [reporte, "dismissed", false]));
      assert.equal(await reporteDe(reporte), "dismissed");
      const huerfana = await nuevaComunidad(db, eva);
      await db.query("update public.communities set owner_id = null where id = $1", [huerfana]);
      await reportar(caro, "community", huerfana);
    });

    await prueba("los tipos de antes siguen igual", async () => {
      const producto = await nuevoProducto(db, ana);
      for (const quien of [beto, caro]) await reportar(quien, "listing", producto);
      assert.equal(await uno("select is_hidden from public.products_services where id = $1", producto), false);
      await reportar(dani, "listing", producto);
      assert.equal(await uno("select is_hidden from public.products_services where id = $1", producto), true);
    });

    // --- Reversion ---

    await check("con reportes abiertos de esos tipos la reversion se niega", async () => {
      const reporte = await nuevoReporte(db, caro, "community", comunidad);
      const conReporte = await estado(db);
      await assert.rejects(revertir(db, REVERSION), /FRENO: quedan reportes abiertos/);
      assert.deepEqual(await estado(db), conReporte);
      await comoUsuario(db, equipo, () => db.query(CERRAR, [reporte, "dismissed", false]));
    });

    await check("la reversion deja todo como estaba, se puede repetir, y se vuelve a aplicar", async () => {
      const aplicada = await estado(db);
      await revertir(db, REVERSION);
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), conTipos);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
    });
  } finally {
    await db.close();
  }
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
