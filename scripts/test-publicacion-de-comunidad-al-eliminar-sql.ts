// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223140000_publicacion_de_comunidad_al_eliminar: al eliminar una publicacion o
// un comentario, lo que esta en revision por seguridad infantil se conserva oculto, lo lee un
// admin, y se termina de quitar al desestimar el ultimo de esos reportes.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-reportes.ts). Cada comprobacion corre en una transaccion que se deshace. PGlite
// tiene una sola conexion: de lo que pasa a la vez solo se prueba que se tomen las filas.
//
//   pnpm exec tsx scripts/test-publicacion-de-comunidad-al-eliminar-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, darRol, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearMarcador, deshaciendo, estado, leerDelRepo, nuevaPublicacion, nuevoEvento, nuevoProducto,
  nuevoReporte, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { crearBaseDeReportes } from "./lib/pglite-reportes";

const NOMBRE = "20261223140000_publicacion_de_comunidad_al_eliminar";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FUNCIONES = [
  "public.eliminar_publicacion_comunidad(uuid)",
  "public.fijar_publicacion_comunidad(uuid,boolean)",
  "vicino_guard.reporte_con_contenido()",
];
const POLITICA = "publicaciones: solo dentro de mi comunidad";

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
  "20261223150000_seguridad_infantil_lo_decide_un_admin",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

const ELIMINAR = "select public.eliminar_publicacion_comunidad($1) as r";
const RESTAURAR = "select public.moderate_set_content_hidden('community_post', $1, false)";
const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, false, null)";
const DESESTIMAR_TODOS = "select public.moderate_dismiss_reports_for_target_atomic('community_post', $1)";
const REPORTAR = "insert into public.reports (reporter_id, target_type, target_id, reason) values ($1, 'community_post', $2, 'spam')";
const FIJAR = "select public.fijar_publicacion_comunidad($1, $2) as r";
const INFANTIL = { motivo: "child_safety" };

/** Como queda lo que se conserva, segun de que publicacion cuelgue. */
const conservada = (madre: string | null = null) => ({ oculta: true, eliminada: true, madre, comentarios: 0 });

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const admin = await nuevoPerfil(db);
    const equipo = await nuevoPerfil(db);
    await darRol(db, admin, "admin");
    await darRol(db, equipo, "moderator");
    const manda = await nuevoPerfil(db);
    const comunidad = await nuevaComunidad(db, manda);
    const [ana, beto, caro, dani] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    for (const id of [ana, beto, caro, dani]) await nuevoMiembro(db, comunidad, id);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const comentario = async (madre: string, autor: string) => {
      const id = randomUUID();
      await db.query(
        `insert into public.community_posts (id, community_id, author_id, parent_post_id, cuerpo)
         values ($1, $2, $3, $4, 'Comentario de prueba')`,
        [id, comunidad, autor, madre],
      );
      return id;
    };
    const eliminar = async (quien: string, id: string) =>
      (await comoUsuario(db, quien, () => db.query<{ r: { borrado: boolean } }>(ELIMINAR, [id]))).rows[0]?.r.borrado;
    const cerrar = (reporte: string, como: "resolved" | "dismissed") =>
      comoUsuario(db, admin, () => db.query(CERRAR, [reporte, como]));
    const infantil = (quien: string, id: string) => nuevoReporte(db, quien, "community_post", id, INFANTIL);
    const fila = async (id: string) =>
      (await db.query<{ oculta: boolean; eliminada: boolean; madre: string | null; comentarios: number }>(
        `select is_hidden as oculta, eliminada_at is not null as eliminada, parent_post_id as madre,
                comentarios_count as comentarios from public.community_posts where id = $1`, [id],
      )).rows[0];
    const siguen = async (...ids: string[]) =>
      (await db.query<{ id: string }>("select id from public.community_posts where id = any($1::uuid[])", [ids]))
        .rows.map((f) => f.id).sort();
    const lee = async (quien: string, ...ids: string[]) =>
      (await comoUsuario(db, quien, () =>
        db.query("select 1 from public.community_posts where id = any($1::uuid[])", [ids]))).rows.length;
    const publicaciones = async () =>
      (await db.query<{ n: number }>("select publicaciones_count as n from public.communities where id = $1", [comunidad])).rows[0]?.n;
    const reporte = async (id: string) =>
      (await db.query<{ tipo: string; objetivo: string; estado: string; critico: boolean }>(
        `select r.target_type::text as tipo, r.target_id as objetivo, r.status::text as estado,
                exists (select 1 from public.critical_reports c where c.report_id = r.id) as critico
           from public.reports r where r.id = $1`, [id],
      )).rows[0];
    /** Ya gasto los que ocultan solos: lo siguiente que reporte se queda a la vista. */
    const gastaSuTope = async (quien: string) => {
      for (let i = 0; i < 3; i++) await nuevoReporte(db, quien, "listing", await nuevoProducto(db, manda), INFANTIL);
    };
    /** Columnas, reglas y notas de la tabla: lo que `estado` no mira. */
    const forma = async () => (await db.query<{ linea: string }>(
      `select format('columna %s %s %s', attname, format_type(atttypid, atttypmod), col_description(attrelid, attnum)) as linea
         from pg_attribute where attrelid = 'public.community_posts'::regclass and attnum > 0 and not attisdropped
       union all
       select format('regla %s %s %s', conname, pg_get_constraintdef(oid), convalidated)
         from pg_constraint where conrelid = 'public.community_posts'::regclass order by 1`,
    )).rows.map((f) => f.linea);
    const politica = async () => (await db.query<{ texto: string }>(
      `select pg_get_expr(polqual, polrelid) as texto from pg_policy
        where polrelid = 'public.community_posts'::regclass and polname = $1`, [POLITICA],
    )).rows[0]?.texto ?? "";

    for (const previa of PREVIAS) await aplicar(db, previa);
    // El arnes trae la funcion sin su comentario, que la reversion tambien devuelve.
    const comentarioDeAntes = (await leerDelRepo("supabase/migrations/20260912200000_comunidades_base.sql"))
      .match(/comment on function public\.eliminar_publicacion_comunidad\(uuid\) is\n[\s\S]*?';/)?.[0];
    assert.ok(comentarioDeAntes);
    await db.exec(comentarioDeAntes);
    const antes = { estado: await estado(db), forma: await forma() };

    await check("si la funcion o la politica vivas no son las conocidas, se niega y no deja nada a medias", async () => {
      const { rows } = await db.query<{ definicion: string }>(
        "select pg_get_functiondef(f::regprocedure) as definicion from unnest($1::text[]) as f", [FUNCIONES]);
      const lectura = await politica();
      const cambios = [
        ...rows.map(({ definicion }) => [definicion.replace("BEGIN", "BEGIN -- otra version"), definicion]),
        [`alter policy "${POLITICA}" on public.community_posts using (is_hidden = false)`,
          `alter policy "${POLITICA}" on public.community_posts using (${lectura})`],
      ];
      assert.equal(cambios.length, FUNCIONES.length + 1);
      for (const [otra = "", laDeSiempre = ""] of cambios) {
        await db.exec(otra);
        const cambiada = await estado(db);
        await assert.rejects(aplicar(db, MIGRACION), /no es la conocida/);
        assert.deepEqual([await estado(db), await forma()], [cambiada, antes.forma]);
        await db.exec(laDeSiempre);
        assert.deepEqual(await estado(db), antes.estado);
      }
    });

    await check("si falta la que deja estos reportes a un admin, se niega", async () => {
      const renombrar = (de: string, a: string) => db.exec(`alter function vicino_guard.${de}(text, uuid) rename to ${a}`);
      await renombrar("lo_decide_un_admin", "todavia_no");
      await assert.rejects(aplicar(db, MIGRACION), /falta aplicar 20261223150000/);
      await renombrar("todavia_no", "lo_decide_un_admin");
      assert.deepEqual([await estado(db), await forma()], [antes.estado, antes.forma]);
    });

    await check("la migracion se aplica y se puede repetir, tambien con saltos de linea de Windows", async () => {
      await aplicar(db, MIGRACION);
      const una = [await estado(db), await forma()];
      await aplicar(db, MIGRACION);
      assert.deepEqual([await estado(db), await forma()], una);
      await db.exec((await leerDelRepo(MIGRACION)).replaceAll("\n", "\r\n"));
      await aplicar(db, MIGRACION);
      assert.deepEqual([await estado(db), await forma()], una);
    });

    await prueba("una publicacion en revision: quien la elimina recibe lo de siempre, y se conserva oculta con sus comentarios", async () => {
      const habia = await publicaciones();
      const id = await nuevaPublicacion(db, comunidad, ana);
      const respuesta = await comentario(id, beto);
      const abierto = await infantil(caro, id);
      assert.equal(await eliminar(ana, id), true);
      assert.deepEqual([await fila(id), await fila(respuesta)], [conservada(), conservada(id)]);
      assert.equal(await publicaciones(), habia, "ya no cuenta en la comunidad");
      assert.deepEqual(await reporte(abierto),
        { tipo: "community_post", objetivo: id, estado: "pending", critico: true }, "sigue en la cola");
      assert.deepEqual([await eliminar(ana, id), await eliminar(beto, respuesta)], [false, false], "para ellos ya no existe");
    });

    await prueba("lo que se conserva solo lo lee un admin", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const respuesta = await comentario(id, beto);
      await infantil(caro, id);
      assert.equal(await lee(ana, id), 1, "oculta, su autora la sigue leyendo");
      await eliminar(ana, id);
      for (const quien of [ana, beto, caro, manda, equipo]) assert.equal(await lee(quien, id, respuesta), 0);
      assert.equal(await lee(admin, id, respuesta), 2);
    });

    await prueba("lo reportado por seguridad infantil lo lee un admin; lo demas, todo el equipo", async () => {
      // En una comunidad privada: un moderador que no es miembro solo lee por serlo.
      const privada = await nuevaComunidad(db, manda, { privada: true });
      const casos: Array<[string, boolean, (id: string) => Promise<unknown>]> = [
        ["sin reportes", true, async () => undefined],
        ["oculta por otro motivo", true, async (id) => {
          await nuevoReporte(db, caro, "community_post", id);
          await db.query("update public.community_posts set is_hidden = true where id = $1", [id]);
        }],
        ["reportada la cuenta de su autora", true, () => nuevoReporte(db, caro, "user", ana, INFANTIL)],
        ["reportada por seguridad infantil", false, (id) => infantil(caro, id)],
        ["con ese reporte ya cerrado", false, async (id) => cerrar(await infantil(caro, id), "dismissed")],
        ["todavia a la vista", false, async (id) => {
          await gastaSuTope(dani);
          await infantil(dani, id);
          assert.equal((await fila(id))?.oculta, false);
        }],
      ];
      for (const [caso, loLeeElEquipo, preparar] of casos) {
        const id = await nuevaPublicacion(db, privada, ana);
        await preparar(id);
        assert.deepEqual([await lee(equipo, id), await lee(admin, id)], [loLeeElEquipo ? 1 : 0, 1], caso);
      }
      const evento = await nuevoEvento(db, manda, privada);
      assert.equal(await lee(equipo, evento.hilo), 1);
      await nuevoReporte(db, caro, "community_event", evento.id, INFANTIL);
      assert.deepEqual([await lee(equipo, evento.hilo), await lee(admin, evento.hilo)], [0, 1], "un evento y su hilo son uno");
    });

    await prueba("eliminada, a cualquiera se le contesta lo mismo que si no existiera", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const suyo = await comentario(id, beto);
      await infantil(caro, id);
      await eliminar(ana, id);
      const contesta = async (quien: string, cual: string) => {
        const llamadas: Array<[string, unknown[]]> = [
          [REPORTAR, [quien, cual]], [FIJAR, [cual, true]], [FIJAR, [cual, false]], [ELIMINAR, [cual]],
          ["select public.publicar_en_comunidad($1, 'Otro comentario', $2)", [comunidad, cual]],
          ["select cuerpo from public.community_posts where id = $1", [cual]],
        ];
        const respuestas: unknown[] = [];
        for (const [sql, parametros] of llamadas) {
          respuestas.push(await comoUsuario(db, quien, async () => {
            await db.exec("savepoint llamada");
            const respuesta = await db.query(sql, parametros).then(
              ({ rows }) => rows,
              ({ code, message }: { code: string; message: string }) => `${code} ${message}`,
            );
            await db.exec("rollback to savepoint llamada");
            return respuesta;
          }));
        }
        return respuestas;
      };
      const siNoExistiera = await contesta(ana, randomUUID());
      assert.deepEqual(siNoExistiera.map((r) => (typeof r === "string" ? r.slice(0, 5) : r)),
        ["PT404", "P0002", "P0002", [{ r: { borrado: false } }], "P0002", []]);
      for (const quien of [ana, beto, dani, manda]) {
        for (const cual of [id, suyo]) assert.deepEqual(await contesta(quien, cual), siNoExistiera);
      }
    });

    await prueba("oculta y sin eliminar, se sigue reportando y se quita de las fijadas", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const fijar = async (si: boolean) => (await comoUsuario(db, manda, () => db.query(FIJAR, [id, si]))).rows;
      assert.deepEqual(await fijar(true), [{ r: { fijada: true } }]);
      await infantil(caro, id);
      assert.equal((await fila(id))?.oculta, true);
      await comoUsuario(db, dani, () => db.query(REPORTAR, [dani, id]));
      await comoUsuario(db, ana, () => rechaza(db, REPORTAR, [ana, id], "PT403", /tu propio contenido/));
      assert.deepEqual(await fijar(false), [{ r: { fijada: false } }]);
    });

    await prueba("lo que se conserva no se restaura, ni por un admin", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const respuesta = await comentario(id, beto);
      await infantil(caro, id);
      await eliminar(ana, id);
      for (const cual of [id, respuesta]) {
        await comoUsuario(db, admin, () => rechaza(db, RESTAURAR, [cual], "23514", /community_posts_eliminada_oculta/));
      }
    });

    await prueba("sin nada que revisar, se quita como siempre", async () => {
      const casos: Array<[string, (id: string) => Promise<unknown>]> = [
        ["sin reportes", async () => undefined],
        ["con un reporte por otro motivo", (id) => nuevoReporte(db, caro, "community_post", id)],
        ["con el reporte ya desestimado", async (id) => cerrar(await infantil(caro, id), "dismissed")],
        ["con un reporte de la cuenta de su autora", () => nuevoReporte(db, caro, "user", ana, INFANTIL)],
      ];
      for (const [caso, preparar] of casos) {
        const id = await nuevaPublicacion(db, comunidad, ana);
        const respuesta = await comentario(id, beto);
        await preparar(id);
        assert.equal(await eliminar(ana, id), true, caso);
        assert.deepEqual(await siguen(id, respuesta), [], caso);
      }
    });

    await prueba("con el reporte confirmado tambien se conserva", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      await cerrar(await infantil(caro, id), "resolved");
      assert.equal(await eliminar(ana, id), true);
      assert.deepEqual(await fila(id), conservada());
    });

    await prueba("un comentario en revision se conserva, lo elimine quien lo elimine y siguiera o no a la vista", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const otro = await comentario(id, dani);
      for (const [quien, aLaVista] of [[beto, false], [ana, false], [manda, false], [equipo, true]] as const) {
        const cual = await comentario(id, beto);
        await infantil(caro, cual);
        assert.equal((await fila(cual))?.oculta, !aLaVista, "a partir del cuarto de caro, ya no se oculta solo");
        assert.equal(await eliminar(quien, cual), true);
        assert.deepEqual(await fila(cual), conservada(id));
        assert.deepEqual(await fila(id), { oculta: false, eliminada: false, madre: null, comentarios: 1 });
      }
      assert.equal((await fila(otro))?.oculta, false);
    });

    await prueba("si la publicacion se quita, el comentario en revision se queda solo", async () => {
      // Con otras a la vista: la cuenta no baja de cero, y en cero no se notaria una de menos.
      for (let i = 0; i < 3; i++) await nuevaPublicacion(db, comunidad, dani);
      const habia = await publicaciones();
      for (const aLaVista of [false, true]) {
        const id = await nuevaPublicacion(db, comunidad, ana);
        const [suyo, otro] = [await comentario(id, beto), await comentario(id, dani)];
        if (aLaVista) await gastaSuTope(caro);
        await infantil(caro, suyo);
        assert.equal((await fila(suyo))?.oculta, !aLaVista);
        assert.equal(await eliminar(ana, id), true);
        assert.deepEqual(await siguen(id, suyo, otro), [suyo]);
        assert.deepEqual(await fila(suyo), conservada());
        assert.equal(await publicaciones(), habia);
      }
    });

    await prueba("el hilo de un evento se quita como siempre, y el evento sigue", async () => {
      const evento = await nuevoEvento(db, manda, comunidad);
      const [suyo, otro] = [await comentario(evento.hilo, beto), await comentario(evento.hilo, dani)];
      await infantil(caro, suyo);
      assert.equal(await eliminar(manda, evento.hilo), true);
      assert.deepEqual(await siguen(evento.hilo, suyo, otro), [suyo]);
      const { rows } = await db.query("select post_id, oculto_por_moderacion from public.community_events where id = $1", [evento.id]);
      assert.deepEqual(rows, [{ post_id: null, oculto_por_moderacion: false }]);
    });

    await prueba("si lo reportado es el hilo, su reporte pasa al evento", async () => {
      const evento = await nuevoEvento(db, manda, comunidad);
      const abierto = await infantil(caro, evento.hilo);
      assert.equal(await eliminar(manda, evento.hilo), true);
      assert.deepEqual(await siguen(evento.hilo), []);
      assert.deepEqual(await reporte(abierto),
        { tipo: "community_event", objetivo: evento.id, estado: "pending", critico: true });
    });

    await prueba("al desestimar el ultimo reporte, se termina de quitar", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const respuesta = await comentario(id, beto);
      const [uno, dos] = [await infantil(caro, id), await infantil(dani, id)];
      await eliminar(ana, id);
      await db.query("update public.community_posts set eliminada_at = eliminada_at - interval '1 day' where id = $1", [id]);
      await cerrar(uno, "dismissed");
      assert.deepEqual(await fila(id), conservada(), "queda otro abierto");
      const { rows } = await db.query("select eliminada_at < now() - interval '1 hour' as antes from public.community_posts where id = $1", [id]);
      assert.deepEqual(rows, [{ antes: true }], "la fecha es la de cuando se elimino");
      await cerrar(dos, "dismissed");
      assert.deepEqual(await siguen(id, respuesta), []);
      assert.equal((await reporte(dos))?.estado, "dismissed");
    });

    await prueba("lo que se termina de quitar queda anotado: quien, cual y de quien, sin lo que decia", async () => {
      const quitadas = async () => (await bitacora(db))
        .filter((f) => f.action === "delete_community_post")
        .map((f) => [f.actor_id, f.target_type, f.target_id, f.metadata]);
      const id = await nuevaPublicacion(db, comunidad, ana);
      const suyo = await comentario(id, beto);
      for (const autor of [ana, dani]) await comentario(id, autor);
      const [uno, dos, delSuyo] = [await infantil(caro, id), await infantil(dani, id), await infantil(caro, suyo)];
      await eliminar(ana, id);
      await cerrar(uno, "dismissed");
      assert.deepEqual(await quitadas(), [], "se sigue conservando");
      await cerrar(dos, "dismissed");
      const publicacion = [admin, "community_post", id, { userId: ana, comment_count: 2 }];
      assert.deepEqual(await quitadas(), [publicacion], "el comentario que sigue en revision no se cuenta");
      // Sin sesion, por SQL: se anota igual, sin persona.
      await db.query("update public.reports set status = 'dismissed' where id = $1", [delSuyo]);
      const delComentario = [null, "community_post", suyo, { userId: beto, comment_count: 0 }];
      assert.deepEqual(new Set(await quitadas()), new Set([publicacion, delComentario]));

      const sinReporte = await nuevaPublicacion(db, comunidad, ana);
      await eliminar(ana, sinReporte);
      const nadieLaElimino = await nuevaPublicacion(db, comunidad, ana);
      await cerrar(await infantil(caro, nadieLaElimino), "dismissed");
      assert.equal((await quitadas()).length, 2, "solo se anota lo que se conservaba");
    });

    await prueba("lo que se conserva no lo suelta un moderador", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const abierto = await infantil(caro, id);
      await eliminar(ana, id);
      await comoUsuario(db, equipo, async () => {
        await rechaza(db, CERRAR, [abierto, "dismissed"], "42501", /seguridad infantil/);
        await rechaza(db, DESESTIMAR_TODOS, [id], "42501", /seguridad infantil/);
      });
      assert.deepEqual(await fila(id), conservada());
    });

    await prueba("al desestimar, toma la publicacion y sus comentarios antes de mirar si ya la eliminaron", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const suyo = await comentario(id, beto);
      const evento = await nuevoEvento(db, manda, comunidad);
      const abiertos = [await infantil(caro, id), await infantil(caro, evento.hilo)];
      // xmax cambia cuando otra subtransaccion toma la fila.
      const tomas = async () => (await db.query<{ id: string; toma: string }>(
        "select id, xmax::text as toma from public.community_posts where id = any($1::uuid[])", [[id, suyo, evento.hilo]],
      )).rows;
      const antes = new Map((await tomas()).map((f) => [f.id, f.toma]));
      await db.exec("savepoint desestimar");
      for (const abierto of abiertos) await cerrar(abierto, "dismissed");
      const tomadas = (await tomas()).filter((f) => f.toma !== antes.get(f.id)).map((f) => f.id).sort();
      // El hilo de un evento, no: eliminarlo espera a las filas de reports.
      assert.deepEqual(tomadas, [id, suyo].sort());
    });

    await prueba("todos de una vez, tambien; con uno confirmado, no", async () => {
      for (const confirmado of [false, true]) {
        const id = await nuevaPublicacion(db, comunidad, ana);
        const [uno] = [await infantil(caro, id), await infantil(dani, id)];
        await eliminar(ana, id);
        if (confirmado) await cerrar(uno, "resolved");
        await comoUsuario(db, admin, () => db.query(DESESTIMAR_TODOS, [id]));
        assert.deepEqual(await siguen(id), confirmado ? [id] : []);
      }
    });

    await prueba("un comentario que se conservo se termina de quitar sin tocar su publicacion", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const [suyo, otro] = [await comentario(id, beto), await comentario(id, dani)];
      const abierto = await infantil(caro, suyo);
      await eliminar(beto, suyo);
      await cerrar(abierto, "dismissed");
      assert.deepEqual(await siguen(id, suyo, otro), [id, otro].sort());
      assert.deepEqual(await fila(id), { oculta: false, eliminada: false, madre: null, comentarios: 1 });
    });

    await prueba("publicacion y comentario en revision: cada uno se va con el suyo", async () => {
      for (const primero of ["comentario", "publicacion"]) {
        const id = await nuevaPublicacion(db, comunidad, ana);
        const suyo = await comentario(id, beto);
        const [delId, delSuyo] = [await infantil(caro, id), await infantil(caro, suyo)];
        await eliminar(ana, id);
        await cerrar(primero === "comentario" ? delSuyo : delId, "dismissed");
        // El comentario acompana a la publicacion mientras ella siga en revision.
        assert.deepEqual(await siguen(id, suyo), primero === "comentario" ? [id, suyo].sort() : [suyo], primero);
        await cerrar(primero === "comentario" ? delId : delSuyo, "dismissed");
        assert.deepEqual(await siguen(id, suyo), [], primero);
      }
    });

    await prueba("desestimar no quita lo que nadie elimino", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      await cerrar(await infantil(caro, id), "dismissed");
      assert.deepEqual(await fila(id), { oculta: true, eliminada: false, madre: null, comentarios: 0 });
      await comoUsuario(db, admin, () => db.query(RESTAURAR, [id]));
      assert.equal((await fila(id))?.oculta, false);
    });

    await prueba("sin sesion, con la cuenta suspendida o sin ser de quien puede, no se elimina nada", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const casos: Array<[string | null, RegExp]> = [[null, /iniciar sesion/], [dani, /No puedes borrar eso/], [ana, /suspendida/]];
      await db.query("update public.profiles set is_hidden = true where id = $1", [ana]);
      for (const [quien, mensaje] of casos) {
        await comoUsuario(db, quien, () => rechaza(db, ELIMINAR, [id], "42501", mensaje));
      }
      assert.deepEqual(await fila(id), { oculta: false, eliminada: false, madre: null, comentarios: 0 });
    });

    await check("de las piezas nuevas, una sesion solo ejecuta la que llama la politica", async () => {
      const { rows } = await db.query<{ quien: string }>(
        `select rol || ' ' || f as quien
           from unnest(array['anon', 'authenticated', 'service_role']) as rol,
                unnest(array['vicino_guard.quitar_publicacion(uuid,boolean)', 'vicino_guard.reporte_suelta_publicacion()',
                             'vicino_guard.publicacion_solo_para_admin(uuid)']) as f
          where has_function_privilege(rol, f, 'EXECUTE')`);
      assert.deepEqual(rows, [{ quien: "authenticated vicino_guard.publicacion_solo_para_admin(uuid)" }]);
    });

    await check("con algo conservado, la reversion se detiene y no cambia nada", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const reporte = await infantil(caro, id);
      await eliminar(ana, id);
      const puesta = [await estado(db), await forma(), await fila(id)];
      await assert.rejects(revertir(db, REVERSION), /hay 1 .*eliminada_at/);
      assert.deepEqual([await estado(db), await forma(), await fila(id)], puesta);
      await cerrar(reporte, "dismissed");
      assert.equal(await fila(id), undefined, "ya decidida, no queda nada que la detenga");
    });

    await check("sin nada conservado, la reversion lo deja como estaba, y la migracion vuelve a entrar", async () => {
      const [viva, oculta] = [await nuevaPublicacion(db, comunidad, ana), await nuevaPublicacion(db, comunidad, ana)];
      await infantil(caro, oculta);
      const puesta = [await estado(db), await forma()];
      await revertir(db, REVERSION);
      await revertir(db, REVERSION);
      const { ledger, ...resto } = await estado(db);
      const { ledger: ledgerDeAntes, ...restoDeAntes } = antes.estado;
      assert.deepEqual(resto, restoDeAntes);
      assert.deepEqual(ledger, ledgerDeAntes);
      assert.deepEqual(await forma(), antes.forma);
      assert.deepEqual(await siguen(viva, oculta), [viva, oculta].sort(), "ninguna publicacion se toca");
      await aplicar(db, MIGRACION);
      assert.deepEqual([await estado(db), await forma()], puesta);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
