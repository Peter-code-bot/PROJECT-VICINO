// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261221203500_reports_tipo_evento y
// 20261221203600_moderacion_de_eventos: un evento de comunidad se reporta, se
// oculta y se restaura por si mismo, tenga o no publicacion en el muro, y lo
// demas sigue igual.
//
// La base trae las tablas, politicas, disparadores y funciones de las
// migraciones (lib/pglite-moderacion.ts) mas 20261221201500, que va antes. Cada
// comprobacion corre en una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-moderacion-de-eventos-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, darRol, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, fichaDeFunciones, nuevaPublicacion,
  nuevaResena, nuevoEvento, nuevoMensaje, nuevoProducto, nuevoReporte, permisosYPoliticas, rechaza, revertir,
} from "./lib/pglite-moderacion";

const EQUIPO = "20261221201500_moderacion_permisos_del_equipo";
const TIPO = "supabase/migrations/20261221203500_reports_tipo_evento.sql";
const NOMBRE = "20261221203600_moderacion_de_eventos";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

const CAMBIAN = [
  "public.moderate_resolve_report_atomic(uuid,text,boolean,text)",
  "public.moderate_set_content_hidden(text,uuid,boolean)",
  "vicino_guard.contenido_es_de(uuid,text,uuid)",
];
const NUEVAS = [
  "vicino_guard.hilo_pasa_sus_reportes()",
  "vicino_guard.moderar_evento(uuid,boolean)",
  "vicino_guard.puedo_ver_evento(uuid)",
  "vicino_guard.reporte_oculta_evento()",
];

const OCULTAR = "select public.moderate_set_content_hidden($1, $2, $3)";
const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, $3, null)";
const DESESTIMAR_TODOS = "select public.moderate_dismiss_reports_for_target_atomic($1::public.report_target_type, $2) as n";
const BORRAR_HILO = "select public.eliminar_publicacion_comunidad($1)";
const EDITAR = `select public.editar_evento_comunidad($1, 'Otro titulo', now() + interval '4 days', 'Parque del barrio')`;
// Lo que manda /api/reports, con la sesion de la persona.
const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason, description)
  values ($1, $2::public.report_target_type, $3, 'spam', null) returning id`;
const PROPIO = /contenido propio/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    await aplicar(db, `supabase/migrations/${EQUIPO}.sql`);
    const admin = await nuevoPerfil(db);
    const modM = await nuevoPerfil(db);
    const modN = await nuevoPerfil(db);
    const ana = await nuevoPerfil(db);
    const beto = await nuevoPerfil(db);
    const caro = await nuevoPerfil(db);
    const dani = await nuevoPerfil(db);
    const eva = await nuevoPerfil(db);
    await darRol(db, admin, "admin");
    for (const id of [modM, modN]) await darRol(db, id, "moderator");
    const comunidad = await nuevaComunidad(db, ana);
    const privada = await nuevaComunidad(db, ana, { privada: true });
    await nuevoMiembro(db, privada, beto);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const ocultar = (quien: string, evento: string, oculto: boolean) =>
      comoUsuario(db, quien, () => db.query(OCULTAR, ["community_event", evento, oculto]));
    const borrarHilo = (quien: string, evento: { hilo: string }) =>
      comoUsuario(db, quien, () => db.query(BORRAR_HILO, [evento.hilo]));
    const loVe = (quien: string, evento: string) => comoUsuario(db, quien, async () =>
      (await db.query("select 1 from public.detalle_evento($1)", [evento])).rows.length === 1);
    const situacion = async (evento: string) =>
      (await db.query<{ oculto: boolean; hilo: string | null; hilo_oculto: boolean | null }>(
        `select e.oculto_por_moderacion as oculto, e.post_id as hilo, p.is_hidden as hilo_oculto
           from public.community_events e left join public.community_posts p on p.id = e.post_id where e.id = $1`, [evento],
      )).rows[0];
    const estaOculto = async (evento: string) => (await situacion(evento))?.oculto;
    const reporte = async (id: string) =>
      (await db.query<{ tipo: string; objetivo: string; estado: string; nota: string | null }>(
        `select target_type::text as tipo, target_id as objetivo, status::text as estado, resolution_notes as nota
           from public.reports where id = $1`, [id],
      )).rows[0];
    const comentarioDeLaMarca = async () =>
      (await db.query<{ c: string }>(
        `select col_description(attrelid, attnum) as c from pg_attribute
          where attrelid = 'public.community_events'::regclass and attname = 'oculto_por_moderacion'`,
      )).rows[0]?.c;

    let antes = await estado(db);
    let fichaAntes = await fichaDeFunciones(db);
    let permisosAntes = await permisosYPoliticas(db);
    const marcaAntes = await comentarioDeLaMarca();

    await check("el tipo nuevo va en su propia migracion, que se puede repetir", async () => {
      for (let vez = 0; vez < 2; vez++) await aplicar(db, TIPO);
      const { rows } = await db.query<{ v: string }>(
        "select unnest(enum_range(null::public.report_target_type))::text as v");
      assert.deepEqual(rows.map((f) => f.v), ["listing", "user", "message", "review", "community_post", "community_event"]);
      antes = await estado(db);
      fichaAntes = await fichaDeFunciones(db);
      permisosAntes = await permisosYPoliticas(db);
    });

    await prueba("con el tipo solo, todavia no se puede reportar un evento", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await comoUsuario(db, caro, () =>
        rechaza(db, REPORTAR, [caro, "community_event", evento.id], "42501", /row-level security/));
    });

    await check("las dos se pueden repetir", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      for (const archivo of [TIPO, MIGRACION]) await aplicar(db, archivo);
      assert.deepEqual(await estado(db), una);
    });

    // -----------------------------------------------------------------------
    // Ocultar y restaurar
    // -----------------------------------------------------------------------
    await prueba("un evento sin hilo se oculta y se restaura por su id, y queda anotado", async () => {
      for (const quien of [admin, modM]) {
        const evento = await nuevoEvento(db, ana, comunidad);
        await borrarHilo(ana, evento);
        assert.deepEqual(await situacion(evento.id), { oculto: false, hilo: null, hilo_oculto: null });
        assert.equal(await loVe(caro, evento.id), true);

        await ocultar(quien, evento.id, true);
        for (const persona of [ana, caro, quien]) assert.equal(await loVe(persona, evento.id), false);
        assert.equal(await estaOculto(evento.id), true);

        await ocultar(quien, evento.id, false);
        for (const persona of [ana, caro, quien]) assert.equal(await loVe(persona, evento.id), true);

        const fila = { actor_id: quien, target_type: "community_event", target_id: evento.id };
        assert.deepEqual((await bitacora(db)).filter((f) => f.target_id === evento.id), [
          { ...fila, action: "hide_community_event", metadata: { hidden: true } },
          { ...fila, action: "unhide_community_event", metadata: { hidden: false } },
        ]);
      }
    });

    await prueba("con hilo, ocultar el evento oculta su publicacion y restaurarlo la devuelve", async () => {
      const publicaciones = async () => (await db.query<{ n: number }>(
        "select publicaciones_count as n from public.communities where id = $1", [comunidad])).rows[0]?.n ?? 0;
      const escrituras = async () => Number((await db.query<{ n: string }>(
        "select n_tup_upd as n from pg_stat_xact_user_tables where relid = 'public.community_events'::regclass")).rows[0]?.n);
      const evento = await nuevoEvento(db, ana, comunidad);
      const cuenta = await publicaciones();
      const previas = await escrituras();

      await ocultar(modM, evento.id, true);
      assert.deepEqual(await situacion(evento.id), { oculto: true, hilo: evento.hilo, hilo_oculto: true });
      assert.equal(await publicaciones(), cuenta - 1);
      // Una sola escritura del evento: es la regla de candados de 20261214120000.
      assert.equal(await escrituras(), previas + 1);

      await ocultar(modN, evento.id, false);
      assert.deepEqual(await situacion(evento.id), { oculto: false, hilo: evento.hilo, hilo_oculto: false });
      assert.equal(await publicaciones(), cuenta);
      assert.equal(await escrituras(), previas + 2);
    });

    await prueba("mientras este oculto no se edita ni abre otro hilo; restaurado, si", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await borrarHilo(ana, evento);
      await ocultar(modM, evento.id, true);
      await comoUsuario(db, ana, () => rechaza(db, EDITAR, [evento.id], "P0002", /Ese evento no esta disponible/));
      assert.deepEqual(await situacion(evento.id), { oculto: true, hilo: null, hilo_oculto: null });

      await ocultar(modM, evento.id, false);
      await comoUsuario(db, ana, () => db.query(EDITAR, [evento.id]));
      const despues = await situacion(evento.id);
      assert.ok(despues?.hilo);
      assert.deepEqual([despues.oculto, despues.hilo_oculto], [false, false]);
    });

    await prueba("ocultar toma la misma llave que editar el evento", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      const tomada = async () => (await db.query(
        `select 1 from pg_locks where locktype = 'advisory' and granted
            and ((classid::bigint << 32) | objid::bigint) = hashtextextended('comunidad:mando:' || $1::text, 0)`, [comunidad],
      )).rows.length === 1;
      assert.equal(await tomada(), false);
      await ocultar(modM, evento.id, true);
      assert.equal(await tomada(), true);
    });

    await prueba("ocultar un evento es del equipo de VICINO", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      for (const quien of [ana, beto, caro]) {
        await comoUsuario(db, quien, () =>
          rechaza(db, OCULTAR, ["community_event", evento.id, true], "42501", /requiere admin o moderator/));
      }
      await comoUsuario(db, null, () =>
        rechaza(db, OCULTAR, ["community_event", evento.id, true], "42501", /permission denied for function/), "anon");
      await comoUsuario(db, modM, () =>
        rechaza(db, OCULTAR, ["community_event", randomUUID(), true], "P0002", /target no encontrado/));
      assert.equal(await estaOculto(evento.id), false);
      assert.deepEqual(await bitacora(db), []);
    });

    // -----------------------------------------------------------------------
    // Eventos propios
    // -----------------------------------------------------------------------
    await prueba("nadie del equipo modera un evento suyo, ni por su hilo; otra persona del equipo si", async () => {
      for (const [duena, otra] of [[modM, modN], [admin, modN], [modM, admin]] as const) {
        const evento = await nuevoEvento(db, duena, await nuevaComunidad(db, duena));
        const delEvento = await nuevoReporte(db, beto, "community_event", evento.id);
        const delHilo = await nuevoReporte(db, beto, "community_post", evento.hilo);
        await comoUsuario(db, duena, async () => {
          for (const [tipo, id, rep] of [["community_event", evento.id, delEvento], ["community_post", evento.hilo, delHilo]]) {
            await rechaza(db, OCULTAR, [tipo, id, true], "42501", PROPIO);
            await rechaza(db, OCULTAR, [tipo, id, false], "42501", PROPIO);
            await rechaza(db, CERRAR, [rep, "dismissed", false], "42501", PROPIO);
            await rechaza(db, CERRAR, [rep, "resolved", true], "42501", PROPIO);
            await rechaza(db, DESESTIMAR_TODOS, [tipo, id], "42501", PROPIO);
          }
        });
        assert.equal(await estaOculto(evento.id), false);
        assert.equal((await reporte(delEvento))?.estado, "pending");

        await comoUsuario(db, otra, () => db.query(CERRAR, [delEvento, "resolved", true]));
        assert.equal(await estaOculto(evento.id), true);
      }
    });

    await prueba("si el hilo lo abrio otra persona, el evento es de las dos", async () => {
      await nuevoMiembro(db, comunidad, modM, "moderator");
      // Editar un evento sin hilo abre uno a nombre de quien edita.
      const conOtroHilo = async (crea: string, edita: string) => {
        const evento = await nuevoEvento(db, crea, comunidad);
        await borrarHilo(ana, evento);
        await comoUsuario(db, edita, () => db.query(EDITAR, [evento.id]));
        return { id: evento.id, hilo: (await situacion(evento.id))?.hilo ?? "" };
      };
      for (const evento of [await conOtroHilo(modM, ana), await conOtroHilo(ana, modM)]) {
        await comoUsuario(db, modM, async () => {
          await rechaza(db, OCULTAR, ["community_event", evento.id, true], "42501", PROPIO);
          await rechaza(db, OCULTAR, ["community_post", evento.hilo, true], "42501", PROPIO);
        });
        await ocultar(modN, evento.id, true);
        assert.equal(await estaOculto(evento.id), true);
      }
    });

    // -----------------------------------------------------------------------
    // Reportes
    // -----------------------------------------------------------------------
    await prueba("un reporte de evento se cierra como los demas", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      const uno = await nuevoReporte(db, beto, "community_event", evento.id);
      const dos = await nuevoReporte(db, caro, "community_event", evento.id);
      await comoUsuario(db, modM, () => db.query(CERRAR, [uno, "resolved", true]));
      assert.equal(await estaOculto(evento.id), true);
      const { rows } = await comoUsuario(db, modN, () => db.query<{ n: number }>(DESESTIMAR_TODOS, ["community_event", evento.id]));
      assert.equal(rows[0]?.n, 1);
      assert.deepEqual([(await reporte(uno))?.estado, (await reporte(dos))?.estado], ["resolved", "dismissed"]);
      assert.deepEqual((await bitacora(db)).map((f) => [f.actor_id, f.action, f.target_type]), [
        [modN, "dismiss_reports_bulk", "community_event"],
        [modM, "hide_community_event", "community_event"],
        [modM, "resolve_report", "report"],
      ]);
    });

    await prueba("un evento lo reporta quien lo puede ver, y a su nombre", async () => {
      const publico = await nuevoEvento(db, ana, comunidad);
      const privado = await nuevoEvento(db, ana, privada);
      const oculto = await nuevoEvento(db, ana, comunidad);
      await ocultar(modM, oculto.id, true);
      const RLS = /row-level security/;
      await comoUsuario(db, caro, async () => {
        await rechaza(db, REPORTAR, [beto, "community_event", publico.id], "42501", RLS);
        for (const id of [privado.id, oculto.id, randomUUID()]) {
          await rechaza(db, REPORTAR, [caro, "community_event", id], "42501", RLS);
        }
        assert.equal((await db.query(REPORTAR, [caro, "community_event", publico.id])).rows.length, 1);
        await rechaza(db, REPORTAR, [caro, "community_event", publico.id], "23505", /reports_reporter_target_unique/);
      });
      for (const quien of [modM, admin]) {
        await comoUsuario(db, quien, () => rechaza(db, REPORTAR, [quien, "community_event", privado.id], "42501", RLS));
      }
      await comoUsuario(db, beto, async () =>
        assert.equal((await db.query(REPORTAR, [beto, "community_event", privado.id])).rows.length, 1));
    });

    await prueba("a los 3 reportes abiertos de personas con cuenta, el evento se oculta solo", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await borrarHilo(ana, evento);
      // Como la deja 20261221204500: el reporte de una cuenta borrada se queda sin persona.
      await db.exec("alter table public.reports alter column reporter_id drop not null");
      await nuevoReporte(db, null, "community_event", evento.id);
      await nuevoReporte(db, beto, "community_event", evento.id, { estado: "dismissed" });
      await nuevoReporte(db, caro, "community_event", evento.id, { estado: "reviewed" });
      await nuevoReporte(db, dani, "community_event", evento.id);
      assert.equal(await estaOculto(evento.id), false);
      await nuevoReporte(db, eva, "community_event", evento.id);
      assert.equal(await estaOculto(evento.id), true);
    });

    await prueba("uno de seguridad infantil lo oculta al primero, con el tope de 3 por cuenta al dia, y siempre entra en la cola critica", async () => {
      const eventos = [];
      for (let i = 0; i < 4; i++) eventos.push(await nuevoEvento(db, ana, comunidad));
      for (const evento of eventos) await nuevoReporte(db, beto, "community_event", evento.id, { motivo: "child_safety" });
      const ocultos = [];
      for (const evento of eventos) ocultos.push(await estaOculto(evento.id));
      assert.deepEqual(ocultos, [true, true, true, false]);
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.critical_reports");
      assert.equal(rows[0]?.n, 4);
    });

    await prueba("al borrar el hilo, sus reportes abiertos pasan al evento, y los cerrados se quedan", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      const abierto = await nuevoReporte(db, beto, "community_post", evento.hilo);
      const cerrado = await nuevoReporte(db, dani, "community_post", evento.hilo, { estado: "dismissed" });
      // Una persona solo tiene un reporte por contenido: el segundo se cierra, como antes.
      const repetido = await nuevoReporte(db, eva, "community_post", evento.hilo);
      const delEvento = await nuevoReporte(db, eva, "community_event", evento.id);
      await borrarHilo(ana, evento);

      const enElEvento = { tipo: "community_event", objetivo: evento.id, estado: "pending", nota: null };
      assert.deepEqual(await reporte(abierto), enElEvento);
      assert.deepEqual(await reporte(delEvento), enElEvento);
      assert.deepEqual(await reporte(cerrado), { tipo: "community_post", objetivo: evento.hilo, estado: "dismissed", nota: null });
      assert.deepEqual(await reporte(repetido), {
        tipo: "community_post", objetivo: evento.hilo, estado: "resolved", nota: "[auto] el contenido fue eliminado",
      });

      // El que paso cuenta para el umbral.
      await nuevoReporte(db, caro, "community_event", evento.id);
      assert.equal(await estaOculto(evento.id), true);
    });

    await prueba("al borrar la comunidad entera, los reportes del hilo se cierran como siempre", async () => {
      const suya = await nuevaComunidad(db, ana);
      const evento = await nuevoEvento(db, ana, suya);
      const id = await nuevoReporte(db, beto, "community_post", evento.hilo);
      await db.query("delete from public.communities where id = $1", [suya]);
      assert.deepEqual(await reporte(id), {
        tipo: "community_post", objetivo: evento.hilo, estado: "resolved", nota: "[auto] el contenido fue eliminado",
      });
    });

    await prueba("borrar lo que no es hilo de un evento cierra sus reportes como siempre", async () => {
      const publicacion = await nuevaPublicacion(db, comunidad, ana);
      const evento = await nuevoEvento(db, ana, comunidad);
      const comentar = async (madre: string) => {
        const id = randomUUID();
        await db.query(`insert into public.community_posts (id, community_id, author_id, cuerpo, parent_post_id)
          values ($1, $2, $3, 'Un comentario', $4)`, [id, comunidad, beto, madre]);
        return id;
      };
      const reportes = [];
      for (const id of [publicacion, await comentar(publicacion), await comentar(evento.hilo)]) {
        reportes.push(await nuevoReporte(db, caro, "community_post", id));
      }
      for (const id of [publicacion, evento.hilo]) await comoUsuario(db, ana, () => db.query(BORRAR_HILO, [id]));
      for (const id of reportes) {
        const fila = await reporte(id);
        assert.deepEqual([fila?.tipo, fila?.estado, fila?.nota], ["community_post", "resolved", "[auto] el contenido fue eliminado"]);
      }
    });

    // -----------------------------------------------------------------------
    // Lo demas sigue igual
    // -----------------------------------------------------------------------
    await prueba("los otros tipos se reportan, se ocultan y se protegen como antes", async () => {
      const producto = await nuevoProducto(db, ana);
      const evento = await nuevoEvento(db, ana, comunidad);
      for (const quien of [beto, caro, dani]) {
        await comoUsuario(db, quien, async () => {
          await db.query(REPORTAR, [quien, "listing", producto]);
          await db.query(REPORTAR, [quien, "community_post", evento.hilo]);
        });
      }
      const { rows } = await db.query<{ o: boolean }>("select is_hidden as o from public.products_services where id = $1", [producto]);
      assert.equal(rows[0]?.o, true);
      assert.deepEqual(await situacion(evento.id), { oculto: true, hilo: evento.hilo, hilo_oculto: true });

      const propios = [
        ["product", await nuevoProducto(db, modM)], ["review", await nuevaResena(db, ana, modM)],
        ["message", (await nuevoMensaje(db, modM, ana)).id], ["community_post", await nuevaPublicacion(db, comunidad, modM)],
      ];
      await comoUsuario(db, modM, async () => {
        for (const [tipo, id] of propios) await rechaza(db, OCULTAR, [tipo, id, true], "42501", PROPIO);
        await rechaza(db, OCULTAR, ["otra_cosa", producto, true], "22023", /target_type invalido: otra_cosa/);
        await db.query(OCULTAR, ["community_post", evento.hilo, false]);
      });
      assert.equal(await estaOculto(evento.id), false);
      const mensaje = await nuevoMensaje(db, ana, beto);
      await comoUsuario(db, caro, () => rechaza(db, REPORTAR, [caro, "message", mensaje.id], "42501", /row-level security/));
      await comoUsuario(db, beto, () => db.query(REPORTAR, [beto, "message", mensaje.id]));
    });

    await prueba("con una sesion no se puede ocultar un evento por fuera de la RPC del panel", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      const DIRECTO = "select vicino_guard.moderar_evento($1, true)";
      const TABLA = "update public.community_events set oculto_por_moderacion = true where id = $1";
      for (const [quien, rol] of [[admin, "authenticated"], [null, "anon"], [null, "service_role"]] as const) {
        await comoUsuario(db, quien, () => rechaza(db, DIRECTO, [evento.id], "42501", /permission denied for/), rol);
      }
      await comoUsuario(db, admin, () => rechaza(db, TABLA, [evento.id], "42501", /permission denied for table/));
    });

    // -----------------------------------------------------------------------
    // Alcance, reversion y guardas
    // -----------------------------------------------------------------------
    await check("solo cambia lo previsto: tres cuerpos, cuatro funciones, dos disparadores y una politica", async () => {
      const ahora = await permisosYPoliticas(db);
      const nombre = (linea: string) => linea.split(" ").slice(0, linea.startsWith("disparador") ? 5 : 3).join(" ");
      assert.deepEqual(permisosAntes.filter((p) => !ahora.includes(p)).map(nombre), ["politica reports.users_can_create_reports INSERT"]);
      assert.deepEqual(ahora.filter((p) => !permisosAntes.includes(p)).map(nombre), [
        "disparador community_posts CREATE TRIGGER hilo_pasa_sus_reportes",
        "disparador reports CREATE TRIGGER trg_reports_oculta_evento",
        "politica reports.users_can_create_reports INSERT",
      ]);

      const ficha = await fichaDeFunciones(db);
      const sin = (f: (typeof ficha)[number]) => ({ ...f, cuerpo: "", nota: "" });
      assert.deepEqual(ficha.filter((f) => !NUEVAS.includes(f.firma)).map(sin), fichaAntes.map(sin));
      const previa = new Map(fichaAntes.map((f) => [f.firma, f.cuerpo]));
      assert.deepEqual(ficha.filter((f) => previa.get(f.firma) !== f.cuerpo).map((f) => f.firma), [...CAMBIAN, ...NUEVAS].sort());

      // De las nuevas, una sesion solo ejecuta la que usa la politica de reports.
      const abiertas = ficha.filter((f) => NUEVAS.includes(f.firma) && /(PUBLIC|anon|authenticated|service_role):/.test(f.permisos));
      assert.deepEqual(abiertas.map((f) => f.firma), ["vicino_guard.puedo_ver_evento(uuid)"]);
      assert.doesNotMatch(abiertas[0]?.permisos ?? "", /PUBLIC|anon|service_role/);
    });

    await check("la reversion de los permisos del equipo se niega mientras esta siga puesta", async () => {
      const puesta = await estado(db);
      await assert.rejects(() => revertir(db, `docs/rollback/${EQUIPO}_rollback.sql`), /revierte antes/);
      assert.deepEqual(await estado(db), puesta);
    });

    await check("la reversion deja todo como estaba, y se puede repetir", async () => {
      assert.notEqual(await comentarioDeLaMarca(), marcaAntes);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
        assert.equal(await comentarioDeLaMarca(), marcaAntes);
      }
    });

    await check("si una funcion no es la conocida, la migracion se niega y no deja nada a medias", async () => {
      await db.exec(`create or replace function public.moderate_set_content_hidden(p_target_type text, p_target_id uuid, p_hidden boolean)
        returns void language plpgsql security definer set search_path to 'public', 'pg_temp'
        as $f$ begin raise exception 'otra version'; end $f$;`);
      const alterada = await estado(db);
      await assert.rejects(() => aplicar(db, MIGRACION), /moderate_set_content_hidden.*no es la conocida/);
      assert.deepEqual(await estado(db), alterada);
    });
  } finally {
    await db.close();
  }

  const otra = await crearBaseModeracion();
  try {
    await check("sin las dos migraciones anteriores se niega y dice cual falta", async () => {
      const limpia = await estado(otra);
      await assert.rejects(() => aplicar(otra, MIGRACION), /falta.*20261221203500/);
      assert.deepEqual(await estado(otra), limpia);
      await aplicar(otra, TIPO);
      const conTipo = await estado(otra);
      await assert.rejects(() => aplicar(otra, MIGRACION), /no es la conocida/);
      assert.deepEqual(await estado(otra), conTipo);
    });

    await check("la reversion se niega si una migracion posterior cambio una de sus funciones", async () => {
      await aplicar(otra, `supabase/migrations/${EQUIPO}.sql`);
      await aplicar(otra, MIGRACION);
      await otra.exec(`create or replace function vicino_guard.moderar_evento(p_evento uuid, p_oculto boolean)
        returns boolean language plpgsql set search_path = '' as $f$ begin raise exception 'posterior'; end $f$;`);
      const posterior = await estado(otra);
      await assert.rejects(() => revertir(otra, REVERSION), /moderar_evento.*revierte antes/);
      assert.deepEqual(await estado(otra), posterior);
    });
  } finally {
    await otra.close();
  }
  terminar();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
