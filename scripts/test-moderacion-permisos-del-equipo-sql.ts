// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261221201500_moderacion_permisos_del_equipo: que puede hacer cada
// rol del equipo con los reportes, las verificaciones, la bitacora y el
// contenido propio, y que lo demas sigue igual.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-moderacion.ts). Cada comprobacion corre en una transaccion que se
// deshace, asi que no dependen unas de otras.
//
//   pnpm exec tsx scripts/test-moderacion-permisos-del-equipo-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, darRol, nuevaComunidad, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, fichaDeFunciones,
  nuevaPublicacion, nuevaResena, nuevoMensaje, nuevoProducto, nuevoReporte, permisosYPoliticas, rechaza, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261221201500_moderacion_permisos_del_equipo";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

const CAMBIAN = [
  "public.approve_verification_atomic(uuid,uuid)",
  "public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)",
  "public.moderate_resolve_report_atomic(uuid,text,boolean,text)",
  "public.moderate_review(uuid,boolean,boolean)",
  "public.moderate_set_content_hidden(text,uuid,boolean)",
  "public.reject_verification_atomic(uuid,text)",
];
const NUEVA = "vicino_guard.contenido_es_de(uuid,text,uuid)";

const OCULTAR = "select public.moderate_set_content_hidden($1, $2, $3)";
const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, $3, null)";
const DESESTIMAR_TODOS = "select public.moderate_dismiss_reports_for_target_atomic($1::public.report_target_type, $2) as n";
const APROBAR = "select public.approve_verification_atomic($1, $2) as r";
const RECHAZAR = "select public.reject_verification_atomic($1, $2) as r";
const PROPIO = /contenido propio/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    const fichaAntes = await fichaDeFunciones(db);
    const permisosAntes = await permisosYPoliticas(db);
    const antes = await estado(db);

    const adminA = await nuevoPerfil(db);
    const adminB = await nuevoPerfil(db);
    const modM = await nuevoPerfil(db);
    const modN = await nuevoPerfil(db);
    const ana = await nuevoPerfil(db);
    const beto = await nuevoPerfil(db);
    const caro = await nuevoPerfil(db);
    for (const id of [adminA, adminB]) await darRol(db, id, "admin");
    for (const id of [modM, modN]) await darRol(db, id, "moderator");
    const comunidad = await nuevaComunidad(db, ana);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const reporte = async (id: string) =>
      (await db.query<{ estado: string; reviso: string | null; con_fecha: boolean; nota: string | null }>(
        `select status::text as estado, reviewed_by as reviso, reviewed_at is not null as con_fecha,
                resolution_notes as nota from public.reports where id = $1`, [id],
      )).rows[0];

    await check("la migracion se aplica y se puede repetir", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    // -----------------------------------------------------------------------
    // Reportes
    // -----------------------------------------------------------------------
    await prueba("un reporte solo cambia por las RPC del panel, no con un UPDATE directo", async () => {
      const id = await nuevoReporte(db, beto, "listing", await nuevoProducto(db, ana), { estado: "dismissed" });
      const directo = () => rechaza(db, "update public.reports set status = 'pending' where id = $1", [id],
        "42501", /permission denied for table reports/);
      for (const quien of [adminA, modM, beto]) await comoUsuario(db, quien, directo);
      await comoUsuario(db, null, directo, "anon");
      assert.equal((await reporte(id))?.estado, "dismissed");
    });

    await prueba("las RPC del panel siguen cerrando reportes y lo anotan", async () => {
      const producto = await nuevoProducto(db, ana);
      const uno = await nuevoReporte(db, beto, "listing", producto);
      await comoUsuario(db, modM, () =>
        db.query("select public.moderate_resolve_report_atomic($1, 'dismissed', false, ' Sin motivo ')", [uno]));
      assert.deepEqual(await reporte(uno), { estado: "dismissed", reviso: modM, con_fecha: true, nota: "Sin motivo" });

      const dos = await nuevoReporte(db, caro, "listing", producto);
      const { rows } = await comoUsuario(db, adminA, () => db.query<{ n: number }>(DESESTIMAR_TODOS, ["listing", producto]));
      assert.equal(rows[0]?.n, 1);
      assert.equal((await reporte(dos))?.reviso, adminA);
      assert.deepEqual((await bitacora(db)).map((f) => [f.actor_id, f.action, f.target_id]), [
        [modM, "dismiss_report", uno],
        [adminA, "dismiss_reports_bulk", producto],
      ]);
    });

    await prueba("borrar una publicacion sigue cerrando sus reportes", async () => {
      const post = await nuevaPublicacion(db, comunidad, ana);
      const id = await nuevoReporte(db, beto, "community_post", post);
      await comoUsuario(db, ana, () => db.query("select public.eliminar_publicacion_comunidad($1)", [post]));
      const fila = await reporte(id);
      assert.equal(fila?.estado, "resolved");
      assert.match(fila?.nota ?? "", /el contenido fue eliminado/);
    });

    // -----------------------------------------------------------------------
    // Mensajes que lee quien modera
    // -----------------------------------------------------------------------
    const lee = (quien: string, mensaje: { id: string; foto: string }) =>
      comoUsuario(db, quien, async () => ({
        texto: (await db.query("select 1 from public.messages where id = $1", [mensaje.id])).rows.length === 1,
        foto: (await db.query("select 1 from storage.objects where name = $1", [mensaje.foto])).rows.length === 1,
      }));
    const SI = { texto: true, foto: true };
    const NO = { texto: false, foto: false };

    // Lo que manda /api/reports, con la sesion de la persona.
    const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason, description)
      values ($1, $2::public.report_target_type, $3, 'spam', null) returning id`;

    await prueba("un mensaje lo reporta quien esta en esa conversacion, y quien modera lo lee mientras siga abierto", async () => {
      const mensaje = await nuevoMensaje(db, ana, beto);
      const ajenos = async () => {
        for (const quien of [caro, modM, modN, adminA]) {
          await comoUsuario(db, quien, () =>
            rechaza(db, REPORTAR, [quien, "message", mensaje.id], "42501", /row-level security/));
        }
      };
      await ajenos();
      assert.deepEqual(await lee(modM, mensaje), NO);

      const { rows } = await comoUsuario(db, beto, () => db.query<{ id: string }>(REPORTAR, [beto, "message", mensaje.id]));
      const id = rows[0]?.id;
      assert.ok(id);
      assert.deepEqual(await lee(modM, mensaje), SI);
      await ajenos();

      await comoUsuario(db, modN, () => db.query(CERRAR, [id, "dismissed", false]));
      assert.deepEqual(await lee(modM, mensaje), NO);
      await ajenos();
      assert.deepEqual(await lee(modM, mensaje), NO);
      await comoUsuario(db, beto, () =>
        rechaza(db, REPORTAR, [beto, "message", randomUUID()], "42501", /row-level security/));
    });

    await prueba("todo lo demas se sigue reportando igual, y solo a nombre propio", async () => {
      const objetivos = [
        ["listing", await nuevoProducto(db, ana)], ["review", await nuevaResena(db, ana, beto)],
        ["user", ana], ["community_post", await nuevaPublicacion(db, comunidad, ana)],
      ] as const;
      for (const [tipo, objetivo] of objetivos) {
        await comoUsuario(db, caro, async () => {
          await rechaza(db, REPORTAR, [beto, tipo, objetivo], "42501", /row-level security/);
          assert.equal((await db.query(REPORTAR, [caro, tipo, objetivo])).rows.length, 1, tipo);
        });
      }
    });

    await prueba("quien participa y un admin siguen leyendo sus mensajes; nadie mas", async () => {
      const mensaje = await nuevoMensaje(db, ana, beto);
      for (const quien of [ana, beto, adminA]) assert.deepEqual(await lee(quien, mensaje), SI);
      for (const quien of [caro, modM]) assert.deepEqual(await lee(quien, mensaje), NO);
    });

    // -----------------------------------------------------------------------
    // Verificaciones
    // -----------------------------------------------------------------------
    const nuevaVerificacion = async (dueno: string, completa = true) =>
      (await db.query<{ id: string }>(
        `insert into public.seller_verification (user_id, status, ine_front_url, ine_back_url, selfie_url, submitted_at)
         values ($1, 'pending', 'frente', $2, 'selfie', now()) returning id`, [dueno, completa ? "reverso" : null],
      )).rows[0]?.id ?? "";
    const verificacion = async (id: string) =>
      (await db.query<Record<string, unknown>>(
        `select v.status::text as estado, v.reviewer_note as nota, p.is_verified as insignia, p.trust_points as puntos,
                (select current_level::text from public.trust_level_verification t where t.user_id = v.user_id) as nivel
           from public.seller_verification v join public.profiles p on p.id = v.user_id where v.id = $1`, [id],
      )).rows[0];

    await prueba("solo un admin decide una verificacion", async () => {
      const id = await nuevaVerificacion(ana);
      for (const quien of [modM, beto]) {
        await comoUsuario(db, quien, async () => {
          await rechaza(db, APROBAR, [id, ana], "42501", /Solo un admin puede aprobar/);
          await rechaza(db, RECHAZAR, [id, "no"], "42501", /Solo un admin puede rechazar/);
        });
      }
      await comoUsuario(db, null, async () => {
        await rechaza(db, APROBAR, [id, ana], "42501", /permission denied for function/);
        await rechaza(db, RECHAZAR, [id, "no"], "42501", /permission denied for function/);
      }, "anon");
      assert.deepEqual(await verificacion(id), { estado: "pending", nota: null, insignia: false, puntos: 0, nivel: null });
      assert.deepEqual(await bitacora(db), []);
    });

    await prueba("aprobar da insignia, nivel y 30 puntos una sola vez, y lo anota a nombre de quien aprobo", async () => {
      const id = await nuevaVerificacion(ana);
      const { rows } = await comoUsuario(db, adminA, () => db.query<{ r: unknown }>(APROBAR, [id, ana]));
      assert.deepEqual(rows[0]?.r, { ok: true, verification_id: id, user_id: ana });
      const aprobada = { estado: "approved", nota: null, insignia: true, puntos: 30, nivel: "verificado" };
      assert.deepEqual(await verificacion(id), aprobada);
      assert.deepEqual(await bitacora(db), [{
        actor_id: adminA, action: "approve_verification", target_type: "verification", target_id: id, metadata: { userId: ana },
      }]);
      await comoUsuario(db, adminB, () => db.query(APROBAR, [id, ana]));
      assert.deepEqual(await verificacion(id), aprobada);
    });

    await prueba("rechazar guarda la nota, retira la insignia y lo anota", async () => {
      const id = await nuevaVerificacion(ana);
      await comoUsuario(db, adminA, () => db.query(APROBAR, [id, ana]));
      const { rows } = await comoUsuario(db, adminB, () => db.query<{ r: unknown }>(RECHAZAR, [id, "  Foto borrosa "]));
      assert.deepEqual(rows[0]?.r, {
        ok: true, verification_id: id, user_id: ana, estado_anterior: "approved", insignia_retirada: true,
      });
      assert.deepEqual(await verificacion(id),
        { estado: "rejected", nota: "Foto borrosa", insignia: false, puntos: 0, nivel: "nuevo" });

      const otra = await nuevaVerificacion(beto);
      await comoUsuario(db, adminB, () => db.query(RECHAZAR, [otra, "   "]));
      const rechazos = (await bitacora(db)).filter((f) => f.action === "reject_verification");
      assert.deepEqual(
        rechazos.map((f) => [f.actor_id, f.target_type, f.target_id, f.metadata]).sort(),
        [[adminB, "verification", id, { note: "Foto borrosa" }], [adminB, "verification", otra, { note: null }]].sort(),
      );
    });

    await prueba("una decision que la base rechaza no deja fila en la bitacora", async () => {
      const propia = await nuevaVerificacion(adminA);
      const incompleta = await nuevaVerificacion(ana, false);
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, APROBAR, [propia, adminA], "VC403", /tu propia verificacion/);
        await rechaza(db, RECHAZAR, [propia, "no"], "VC403", /tu propia verificacion/);
        await rechaza(db, APROBAR, [incompleta, ana], "23514", /sin los tres documentos/);
        await rechaza(db, APROBAR, [incompleta, beto], "22023", /no pertenece al usuario/);
        await rechaza(db, APROBAR, [randomUUID(), ana], "P0002", /no encontrada/);
        await rechaza(db, RECHAZAR, [randomUUID(), "no"], "P0002", /no encontrada/);
      });
      assert.deepEqual(await bitacora(db), []);
    });

    // -----------------------------------------------------------------------
    // Bitacora
    // -----------------------------------------------------------------------
    const ANOTAR = `insert into public.audit_log (actor_id, action, target_type, target_id, metadata)
      values ($1, 'notify_authority', 'report', 'x', '{}'::jsonb)`;

    await prueba("un admin anota a su nombre, con la fecha y el id que pone la base", async () => {
      await comoUsuario(db, adminA, () => db.query(ANOTAR, [adminA]));
      const { rows } = await db.query(
        "select 1 from public.audit_log where actor_id = $1 and created_at = now() and id is not null", [adminA]);
      assert.equal(rows.length, 1);
    });

    await prueba("nadie anota a nombre de otra persona, ni elige la fecha o el id", async () => {
      const conColumna = (columna: string, valor: string) =>
        `insert into public.audit_log (actor_id, action, ${columna}) values ($1, 'x', ${valor})`;
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, ANOTAR, [adminB], "42501", /row-level security/);
        await rechaza(db, ANOTAR, [null], "42501", /row-level security/);
        for (const [columna, valor] of [["created_at", "now() + interval '1 year'"], ["created_at", "DEFAULT"],
          ["id", "gen_random_uuid()"]] as const) {
          await rechaza(db, conColumna(columna, valor), [adminA], "42501", /permission denied for table audit_log/);
        }
      });
      for (const quien of [modM, beto]) {
        await comoUsuario(db, quien, () => rechaza(db, ANOTAR, [quien], "42501", /row-level security/));
      }
      await comoUsuario(db, null, () => rechaza(db, ANOTAR, [adminA], "42501", /permission denied for table audit_log/), "anon");
      assert.deepEqual(await bitacora(db), []);
    });

    // -----------------------------------------------------------------------
    // Contenido propio
    // -----------------------------------------------------------------------
    const contenidos: Array<{ que: string; tipo: string; reporte: string; crear: (dueno: string) => Promise<string> }> = [
      { que: "su anuncio", tipo: "product", reporte: "listing", crear: (d) => nuevoProducto(db, d, true) },
      { que: "la resena que escribio", tipo: "review", reporte: "review", crear: (d) => nuevaResena(db, d, ana) },
      { que: "la resena que recibio", tipo: "review", reporte: "review", crear: (d) => nuevaResena(db, ana, d) },
      { que: "su mensaje", tipo: "message", reporte: "message", crear: async (d) => (await nuevoMensaje(db, d, ana)).id },
      { que: "su publicacion", tipo: "community_post", reporte: "community_post", crear: (d) => nuevaPublicacion(db, comunidad, d) },
    ];
    const TABLA: Record<string, string> = {
      product: "products_services", review: "reviews", message: "messages", community_post: "community_posts", profile: "profiles",
    };
    const oculto = async (tipo: string, id: string) =>
      (await db.query<{ o: boolean }>(`select is_hidden as o from public.${TABLA[tipo]} where id = $1`, [id])).rows[0]?.o;

    for (const { que, tipo, reporte: tipoDeReporte, crear } of contenidos) {
      await prueba(`nadie del equipo modera ${que}; otra persona del equipo si`, async () => {
        for (const [duena, otra] of [[modM, modN], [adminA, modN], [modM, adminB], [adminA, adminB]] as const) {
          const id = await crear(duena);
          const antes = await oculto(tipo, id);
          const rep = await nuevoReporte(db, beto, tipoDeReporte, id);
          const filas = (await bitacora(db)).length;
          await comoUsuario(db, duena, async () => {
            await rechaza(db, OCULTAR, [tipo, id, true], "42501", PROPIO);
            await rechaza(db, OCULTAR, [tipo, id, false], "42501", PROPIO);
            await rechaza(db, CERRAR, [rep, "dismissed", false], "42501", PROPIO);
            await rechaza(db, CERRAR, [rep, "resolved", false], "42501", PROPIO);
            await rechaza(db, CERRAR, [rep, "resolved", true], "42501", PROPIO);
            await rechaza(db, DESESTIMAR_TODOS, [tipoDeReporte, id], "42501", PROPIO);
          });
          assert.equal(await oculto(tipo, id), antes);
          assert.equal((await reporte(rep))?.estado, "pending");
          assert.equal((await bitacora(db)).length, filas);

          await comoUsuario(db, otra, () => db.query(CERRAR, [rep, "resolved", true]));
          assert.equal(await oculto(tipo, id), true);
          await comoUsuario(db, otra, () => db.query(OCULTAR, [tipo, id, false]));
          assert.equal(await oculto(tipo, id), false);
          assert.equal((await reporte(rep))?.reviso, otra);
          assert.equal((await bitacora(db)).length, filas + 3);
        }
      });
    }

    await prueba("nadie del equipo cierra un reporte contra su propia cuenta, ni se suspende o reactiva", async () => {
      const sobreAdmin = await nuevoReporte(db, beto, "user", adminA);
      const sobreModerador = await nuevoReporte(db, beto, "user", modM);
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, OCULTAR, ["profile", adminA, true], "42501", PROPIO);
        await rechaza(db, OCULTAR, ["profile", adminA, false], "42501", PROPIO);
        await rechaza(db, CERRAR, [sobreAdmin, "dismissed", false], "42501", PROPIO);
        await rechaza(db, DESESTIMAR_TODOS, ["user", adminA], "42501", PROPIO);
      });
      await comoUsuario(db, modM, async () => {
        await rechaza(db, CERRAR, [sobreModerador, "dismissed", false], "42501", PROPIO);
        await rechaza(db, OCULTAR, ["profile", ana, true], "42501", /suspender usuarios requiere admin/);
      });
      await comoUsuario(db, modN, () => db.query(CERRAR, [sobreModerador, "dismissed", false]));
      await comoUsuario(db, adminB, () => db.query(CERRAR, [sobreAdmin, "resolved", true]));
      assert.equal(await oculto("profile", adminA), true);
      assert.equal((await reporte(sobreModerador))?.reviso, modN);
    });

    await prueba("moderate_review sigue la misma regla y sigue siendo de admin", async () => {
      const propia = await nuevaResena(db, adminA, ana);
      const recibida = await nuevaResena(db, ana, adminA);
      const ajena = await nuevaResena(db, ana, beto);
      const DECIDIR = "select public.moderate_review($1, $2, true)";
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, DECIDIR, [propia, true], "42501", PROPIO);
        await rechaza(db, DECIDIR, [recibida, false], "42501", PROPIO);
        await db.query(DECIDIR, [ajena, false]);
        await rechaza(db, DECIDIR, [randomUUID(), true], "P0002", /review no encontrada/);
      });
      await comoUsuario(db, adminB, () => db.query(DECIDIR, [recibida, false]));
      await comoUsuario(db, modM, () => rechaza(db, DECIDIR, [ajena, true], "42501", /requiere admin/));
      const { rows } = await db.query<{ id: string }>("select id from public.reviews where not visible");
      assert.deepEqual(rows.map((f) => f.id).sort(), [ajena, recibida].sort());
    });

    await prueba("lo que ya se rechazaba se sigue rechazando igual", async () => {
      const producto = await nuevoProducto(db, ana);
      const rep = await nuevoReporte(db, beto, "listing", producto);
      for (const quien of [beto, ana]) {
        await comoUsuario(db, quien, async () => {
          await rechaza(db, OCULTAR, ["product", producto, true], "42501", /requiere admin o moderator/);
          await rechaza(db, CERRAR, [rep, "dismissed", false], "42501", /requiere admin o moderator/);
          await rechaza(db, DESESTIMAR_TODOS, ["listing", producto], "42501", /requiere admin o moderator/);
        });
      }
      await comoUsuario(db, modM, async () => {
        await rechaza(db, OCULTAR, ["otra_cosa", producto, true], "22023", /target_type invalido: otra_cosa/);
        await rechaza(db, OCULTAR, [null, producto, true], "22023", /target_type invalido/);
        await rechaza(db, OCULTAR, ["product", randomUUID(), true], "P0002", /target no encontrado/);
        await rechaza(db, CERRAR, [randomUUID(), "dismissed", false], "P0002", /reporte no encontrado/);
        await rechaza(db, CERRAR, [rep, "pending", false], "22023", /parametros de moderacion invalidos/);
      });
    });

    await prueba("la funcion que dice de quien es algo no se puede llamar con una sesion", async () => {
      const LLAMAR = "select vicino_guard.contenido_es_de($1, 'product', $2)";
      await comoUsuario(db, adminA, () => rechaza(db, LLAMAR, [ana, randomUUID()], "42501", /permission denied for function/));
      await comoUsuario(db, null, () => rechaza(db, LLAMAR, [ana, randomUUID()], "42501", /permission denied for function/), "anon");
      await comoUsuario(db, null, () => rechaza(db, LLAMAR, [ana, randomUUID()], "42501", /permission denied for/), "service_role");
    });

    // -----------------------------------------------------------------------
    // Alcance, reversion y guardas
    // -----------------------------------------------------------------------
    await check("solo cambia lo previsto: seis cuerpos, una funcion, dos politicas y los permisos de dos tablas", async () => {
      const ahora = await permisosYPoliticas(db);
      const quitados = permisosAntes.filter((p) => !ahora.includes(p));
      const puestos = ahora.filter((p) => !permisosAntes.includes(p));
      const nombre = (linea: string) => linea.split(" ").slice(0, 3).join(" ");
      assert.deepEqual(quitados.map(nombre), [
        "politica audit_log.admins_insert_audit INSERT", "politica reports.users_can_create_reports INSERT",
        "tabla public.audit_log anon:INSERT", "tabla public.audit_log authenticated:INSERT",
        "tabla public.reports anon:UPDATE", "tabla public.reports authenticated:UPDATE",
      ]);
      assert.deepEqual(puestos.map(nombre), [
        ...["action", "actor_id", "metadata", "target_id", "target_type"]
          .map((columna) => `columna public.audit_log.${columna} authenticated:INSERT`),
        "politica audit_log.admins_insert_audit INSERT", "politica reports.users_can_create_reports INSERT",
      ]);

      const ficha = await fichaDeFunciones(db);
      const sin = (f: (typeof ficha)[number]) => ({ ...f, cuerpo: "", nota: "" });
      assert.deepEqual(ficha.filter((f) => f.firma !== NUEVA).map(sin), fichaAntes.map(sin));
      const previa = new Map(fichaAntes.map((f) => [f.firma, f.cuerpo]));
      assert.deepEqual(ficha.filter((f) => previa.get(f.firma) !== f.cuerpo).map((f) => f.firma), [...CAMBIAN, NUEVA]);
      const duenio = ficha.find((f) => f.firma === NUEVA)?.permisos.split(":")[0];
      assert.equal(ficha.find((f) => f.firma === NUEVA)?.permisos, `${duenio}:EXECUTE`, "solo su dueno la ejecuta");
    });

    await check("la reversion deja todo como estaba, y se puede repetir", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
    });

    const conOtroCuerpo = `create or replace function public.moderate_review(p_review_id uuid, p_visible boolean, p_clear_reported boolean default false)
      returns void language plpgsql security definer set search_path = '' as $f$ begin raise exception 'otra version'; end $f$;`;

    await check("si una funcion no es la conocida, la migracion se niega y no deja nada a medias", async () => {
      await db.exec(conOtroCuerpo);
      const alterada = await estado(db);
      await assert.rejects(() => aplicar(db, MIGRACION), /moderate_review.*no es la conocida/);
      assert.deepEqual(await estado(db), alterada);
    });
  } finally {
    await db.close();
  }

  const otra = await crearBaseModeracion();
  try {
    await check("si queda un permiso dado por otro rol, la migracion se niega y no deja nada a medias", async () => {
      // El REVOKE del dueno no quita lo que concedio un tercero.
      await otra.exec(`create role tercero; grant usage on schema public to tercero;
        grant update on public.reports to tercero with grant option;
        set role tercero; grant update (status) on public.reports to authenticated; reset role;`);
      const conSobrante = await estado(otra);
      await assert.rejects(() => aplicar(otra, MIGRACION), /authenticated conserva UPDATE en reports/);
      assert.deepEqual(await estado(otra), conSobrante);
      await otra.exec("set role tercero; revoke update (status) on public.reports from authenticated; reset role;");
    });

    await check("la reversion se niega si una migracion posterior cambio una de sus funciones", async () => {
      await aplicar(otra, MIGRACION);
      await otra.exec(`create or replace function public.moderate_review(p_review_id uuid, p_visible boolean, p_clear_reported boolean default false)
        returns void language plpgsql security definer set search_path = '' as $f$ begin raise exception 'posterior'; end $f$;`);
      const posterior = await estado(otra);
      await assert.rejects(() => revertir(otra, REVERSION), /moderate_review.*revierte antes/);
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
