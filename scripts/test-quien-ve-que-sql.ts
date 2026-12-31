// Quien lee y quien escribe directamente verificaciones, bloqueos, reportes y comunidades, segun quien sea.
// Cubre las celdas de docs/QUIEN-PUEDE-QUE.md que no tenian prueba.
// Correr: pnpm exec tsx scripts/test-quien-ve-que-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  bloquear, comoUsuario, darRol, MIGRACION_BUSCAR_Y_MANDO, nuevaComunidad, nuevoMiembro, nuevoPerfil,
} from "./lib/pglite-comunidades";
import {
  aplicar, crearMarcador, deshaciendo, leerDelRepo, nuevaPublicacion, nuevoEvento, nuevoProducto, nuevoReporte,
  rechaza,
} from "./lib/pglite-moderacion";
import { crearBaseDeReportes } from "./lib/pglite-reportes";

/** Las que cambian quien lee o escribe estas tablas, en su orden. */
const MIGRACIONES = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
  "20261222160000_reportes_comprobados",
  "20261222170000_restauracion_y_resenas",
  "20261222230000_reportes_ritmo_por_motivo",
  "20261223150000_seguridad_infantil_lo_decide_un_admin",
  "20261223140000_publicacion_de_comunidad_al_eliminar",
];

async function politica(archivo: string, patron: RegExp): Promise<string> {
  const encontrada = (await leerDelRepo(`supabase/migrations/${archivo}.sql`)).match(patron);
  assert.ok(encontrada, `${archivo} ya no trae ${patron}`);
  return encontrada[0];
}

/** Las reglas que el arnes no carga, del texto de la migracion que dejo cada una. */
async function reglasDeVerdad(): Promise<string> {
  const rendimiento = "20260602000001_optimize_rls_performance";
  const documentos = "20260825000002_verification_docs_storage_update_delete";
  const comunidades = "20260912240000_comunidades_correcciones";
  return [
    'drop policy "users_manage_own_blocks" on public.user_blocks;',
    await politica("20260429120001_moderation_rls", /CREATE POLICY "users_manage_own_blocks"[\s\S]*?;/),
    await politica(rendimiento, /ALTER POLICY "users_manage_own_blocks"[\s\S]*?;/),
    await politica(rendimiento, /ALTER POLICY "Users can view own verification"[\s\S]*?;/),
    await politica(rendimiento, /ALTER POLICY "Admin can manage verifications"[\s\S]*?;/),
    await politica("20260826150000_seller_verification_no_self_approval", /ALTER POLICY "Users can update own verification"[\s\S]*?;/),
    await politica("20260826151000_seller_verification_insert_pending_only", /ALTER POLICY "Users can submit verification"[\s\S]*?;/),
    await politica("20260320000017_storage_buckets", /CREATE POLICY "Owner read verification docs"[\s\S]*?;/),
    await politica("20260320000017_storage_buckets", /CREATE POLICY "Owner upload verification docs"[\s\S]*?;/),
    await politica(rendimiento, /ALTER POLICY "Owner read verification docs"[\s\S]*?;/),
    await politica(rendimiento, /ALTER POLICY "Owner upload verification docs"[\s\S]*?;/),
    await politica(documentos, /CREATE POLICY "Owner update verification docs"[\s\S]*?;/),
    await politica(documentos, /CREATE POLICY "Owner delete verification docs"[\s\S]*?;/),
    await politica(comunidades, /create or replace function public\.solicitudes_de_comunidad\([\s\S]*?\n\$function\$;/),
    await politica(comunidades, /revoke execute on function public\.solicitudes_de_comunidad\(uuid, timestamp with time zone, uuid, integer\)[^;]*;/),
    await politica(comunidades, /grant  execute on function public\.solicitudes_de_comunidad\(uuid, timestamp with time zone, uuid, integer\)[^;]*;/),
    // La constancia que piden los documentos, y la funcion que contesta por ella.
    `create function auth.role() returns text language sql stable
       as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;`,
    await politica("20260826285000_constancia_objetos_creados_fuera_de_banda", /create table if not exists public\.verification_consent \([\s\S]*?\n\);/),
    await leerDelRepo("supabase/migrations/20260826290000_rpc_consentimiento_biometrico.sql"),
    await politica("20261231001900_verificacion_consentimiento_nivel_y_bitacora",
      /CREATE OR REPLACE FUNCTION public\.tiene_consentimiento_biometrico[\s\S]*?\n\$function\$;/),
    // Con el permiso de la tabla puesto, lo que cierra la puerta es la regla.
    `grant select, insert, update, delete on storage.objects to anon, authenticated;
     grant select on public.user_blocks, public.reports, public.critical_reports, public.audit_log to anon, authenticated;`,
  ].join("\n");
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    for (const nombre of MIGRACIONES) await aplicar(db, `supabase/migrations/${nombre}.sql`);
    await aplicar(db, MIGRACION_BUSCAR_Y_MANDO);
    await db.exec(await reglasDeVerdad());
    await aplicar(db, "supabase/migrations/20261231007000_documentos_con_constancia_guardada.sql");

    const [ana, beto, caro, moderador, admin] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    await darRol(db, moderador, "moderator");
    await darRol(db, admin, "admin");
    const PERSONAS = { "sin sesion": null, ana, beto, caro, moderador, admin } as const;
    type Persona = keyof typeof PERSONAS;

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const como = <T>(quien: Persona, fn: () => Promise<T>) =>
      comoUsuario(db, PERSONAS[quien], fn, PERSONAS[quien] ? "authenticated" : "anon");

    /** Si a esa persona le contesta algo. Sin permiso (42501), contenido propio (PT403) y cero filas son que no. Lo que escriba se deshace. */
    const leContesta = (persona: string | null, sql: string, valores: unknown[]) =>
      comoUsuario(db, persona, async () => {
        await db.exec("savepoint intento");
        let contesta = false;
        let rechazo: { code?: string } | undefined;
        try {
          contesta = (await db.query(sql, valores)).rows.length > 0;
        } catch (error) {
          rechazo = error as { code?: string };
        }
        await db.exec("rollback to savepoint intento; release savepoint intento");
        assert.ok(!rechazo || ["42501", "PT403"].includes(rechazo.code ?? ""), `${sql}: ${rechazo?.code} ${rechazo}`);
        return contesta;
      }, persona ? "authenticated" : "anon");
    const quienesVen = async (sql: string, ...valores: unknown[]): Promise<Persona[]> => {
      const ven: Persona[] = [];
      for (const quien of Object.keys(PERSONAS) as Persona[]) {
        if (await leContesta(PERSONAS[quien], sql, valores)) ven.push(quien);
      }
      return ven;
    };
    /** Cuantas filas cambio, sin que nadie se queje. */
    const cambia = async (quien: Persona, sql: string, valores: unknown[]) =>
      (await como(quien, () => db.query(sql, valores))).affectedRows ?? 0;

    // --- Verificaciones ----------------------------------------------------
    const VERIFICACION = `insert into public.seller_verification (user_id, status, ine_front_url, ine_back_url, selfie_url)
      values ($1, $2, 'frente', 'reverso', 'selfie') returning id`;
    const nuevaVerificacion = async () =>
      (await db.query<{ id: string }>(VERIFICACION, [ana, "pending"])).rows[0]?.id ?? "";

    await prueba("una solicitud de verificacion la leen su duena y un admin; un moderador no", async () => {
      const id = await nuevaVerificacion();
      assert.deepEqual(await quienesVen("select id from public.seller_verification where id = $1", id), ["ana", "admin"]);
    });

    await prueba("cada quien manda la suya, siempre por decidir, y nadie se la aprueba", async () => {
      for (const quien of ["beto", "moderador"] as const) {
        await como(quien, () => rechaza(db, VERIFICACION, [ana, "pending"], "42501", /row-level security/));
      }
      await como("sin sesion", () => rechaza(db, VERIFICACION, [ana, "pending"], "42501", /permission denied/));
      await como("ana", () => rechaza(db, VERIFICACION, [ana, "approved"], "VC403", /tu propia verificacion/));
      const id = (await como("ana", () => db.query<{ id: string }>(VERIFICACION, [ana, "pending"]))).rows[0]?.id;
      const APROBAR = "update public.seller_verification set status = 'approved' where id = $1";
      await como("ana", () => rechaza(db, APROBAR, [id], "VC403", /tu propia verificacion/));
      for (const quien of ["beto", "moderador"] as const) assert.equal(await cambia(quien, APROBAR, [id]), 0, quien);
      // Un admin tampoco decide la suya.
      const suya = (await como("admin", () => db.query<{ id: string }>(VERIFICACION, [admin, "pending"]))).rows[0]?.id;
      await como("admin", () => rechaza(db, APROBAR, [suya], "VC403", /tu propia verificacion/));
    });

    await prueba("las fotos de los documentos solo las lee y las cambia su duena con su sesion", async () => {
      // El panel de verificaciones las ensena desde el servidor, a un admin.
      const ruta = `${ana}/ine-frente.png`;
      const SUBIR = "insert into storage.objects (bucket_id, name) values ('verification-documents', $1)";
      // Primero guarda cada quien su constancia: la de los demas no les abre la carpeta de ana.
      await como("ana", () => rechaza(db, SUBIR, [ruta], "42501", /row-level security/));
      for (const quien of ["ana", "beto", "moderador", "admin"] as const) {
        await como(quien, () => db.query("select public.registrar_consentimiento_biometrico('2026-08')"));
      }
      for (const quien of ["sin sesion", "beto", "moderador", "admin"] as const) {
        await como(quien, () => rechaza(db, SUBIR, [ruta], "42501", /row-level security/));
      }
      await como("ana", () => db.query(SUBIR, [ruta]));
      assert.deepEqual(await quienesVen("select id from storage.objects where name = $1", ruta), ["ana"]);
      const QUITAR = "delete from storage.objects where name = $1";
      for (const quien of ["sin sesion", "beto", "moderador", "admin"] as const) assert.equal(await cambia(quien, QUITAR, [ruta]), 0, quien);
      assert.equal(await cambia("ana", QUITAR, [ruta]), 1);
    });

    // --- Bloqueos ----------------------------------------------------------
    await prueba("un bloqueo solo lo ve quien lo puso: ni la otra persona ni el equipo", async () => {
      await bloquear(db, ana, beto);
      assert.deepEqual(await quienesVen("select id from public.user_blocks where blocked_id = $1", beto), ["ana"]);
    });

    await prueba("cada quien pone y quita los suyos, y nadie los de otra persona", async () => {
      const PONER = "insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)";
      for (const quien of ["beto", "moderador", "admin"] as const) {
        await como(quien, () => rechaza(db, PONER, [ana, caro], "42501", /row-level security/));
      }
      await como("sin sesion", () => rechaza(db, PONER, [ana, caro], "42501", /./));
      await como("ana", () => rechaza(db, PONER, [ana, ana], "23514", /./));
      await como("ana", () => db.query(PONER, [ana, beto]));
      const QUITAR = "delete from public.user_blocks where blocker_id = $1 and blocked_id = $2";
      for (const quien of ["beto", "moderador", "admin"] as const) assert.equal(await cambia(quien, QUITAR, [ana, beto]), 0, quien);
      assert.equal(await cambia("ana", QUITAR, [ana, beto]), 1);
    });

    // --- Reportes ----------------------------------------------------------
    await prueba("un reporte lo leen quien lo hizo y el equipo; la persona reportada no", async () => {
      const id = await nuevoReporte(db, caro, "listing", await nuevoProducto(db, ana));
      assert.deepEqual(await quienesVen("select id from public.reports where id = $1", id), ["caro", "moderador", "admin"]);
    });

    await prueba("reporta cualquiera con sesion, tambien el equipo, y a su nombre; lo propio no", async () => {
      const producto = await nuevoProducto(db, ana);
      const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason)
        values ($1, 'listing', $2, 'spam') returning id`;
      for (const [quien, persona] of Object.entries(PERSONAS)) {
        const puede = !["sin sesion", "ana"].includes(quien);
        assert.equal(await leContesta(persona, REPORTAR, [persona ?? beto, producto]), puede, quien);
        if (quien !== "beto") assert.equal(await leContesta(persona, REPORTAR, [beto, producto]), false, `${quien}, a nombre de beto`);
      }
    });

    await prueba("ocultar, restaurar y cerrar es del equipo; suspender una cuenta y lo de seguridad infantil, de un admin", async () => {
      const producto = await nuevoProducto(db, ana);
      const reporte = await nuevoReporte(db, caro, "listing", producto);
      const delicado = await nuevoProducto(db, ana);
      const infantil = await nuevoReporte(db, caro, "listing", delicado, { motivo: "child_safety" });
      const CERRAR = "select public.moderate_resolve_report_atomic($1, 'dismissed', false, null)";
      const OCULTAR = "select public.moderate_set_content_hidden($1, $2, $3)";
      const EQUIPO: Persona[] = ["moderador", "admin"];
      const casos: Array<[string, unknown[], Persona[]]> = [
        [OCULTAR, ["product", producto, true], EQUIPO],
        [OCULTAR, ["product", producto, false], EQUIPO],
        [CERRAR, [reporte], EQUIPO],
        [CERRAR, [infantil], ["admin"]],
        [OCULTAR, ["product", delicado, false], ["admin"]],
        [OCULTAR, ["profile", ana, true], ["admin"]],
      ];
      for (const [sql, valores, pueden] of casos) {
        assert.deepEqual(await quienesVen(sql, ...valores), pueden, `${sql} ${valores[0]} ${valores[2]}`);
      }
    });

    await prueba("el expediente de seguridad infantil y la bitacora los lee un admin", async () => {
      const id = await nuevoReporte(db, caro, "listing", await nuevoProducto(db, ana), { motivo: "child_safety" });
      assert.deepEqual(await quienesVen("select id from public.critical_reports where report_id = $1", id), ["admin"]);
      const anotada = randomUUID();
      await db.query("insert into public.audit_log (actor_id, action, target_type, target_id) values ($1, 'de_prueba', 'user', $2)", [admin, anotada]);
      assert.deepEqual(await quienesVen("select id from public.audit_log where target_id::text = $1", anotada), ["admin"]);
    });

    // --- Comunidades -------------------------------------------------------
    await prueba("el directorio pide sesion; una comunidad oculta solo la ven quien la administra y el equipo", async () => {
      const LEER = "select id from public.communities where id = $1";
      const conSesion: Persona[] = ["ana", "beto", "caro", "moderador", "admin"];
      assert.deepEqual(await quienesVen(LEER, await nuevaComunidad(db, ana)), conSesion);
      assert.deepEqual(await quienesVen(LEER, await nuevaComunidad(db, ana, { privada: true })), conSesion);
      for (const estado of [{ oculta: true }, { archivada: true }]) {
        const comunidad = await nuevaComunidad(db, ana, estado);
        await nuevoMiembro(db, comunidad, beto, "moderator");
        await nuevoMiembro(db, comunidad, caro);
        assert.deepEqual(await quienesVen(LEER, comunidad), ["ana", "moderador", "admin"]);
      }
    });

    await prueba("el muro de una publica se lee con sesion; el de una privada, siendo parte o del equipo", async () => {
      const LEER = "select id from public.community_posts where id = $1";
      const publica = await nuevaComunidad(db, ana);
      const privada = await nuevaComunidad(db, ana, { privada: true });
      for (const comunidad of [publica, privada]) await nuevoMiembro(db, comunidad, beto);
      assert.deepEqual(await quienesVen(LEER, await nuevaPublicacion(db, publica, ana)), ["ana", "beto", "caro", "moderador", "admin"]);
      const enPrivada = await nuevaPublicacion(db, privada, ana);
      assert.deepEqual(await quienesVen(LEER, enPrivada), ["ana", "beto", "moderador", "admin"]);
      await nuevoMiembro(db, privada, caro, "moderator");
      assert.deepEqual(await quienesVen(LEER, enPrivada), ["ana", "beto", "caro", "moderador", "admin"]);
    });

    await prueba("quien esta en una comunidad lo leen esa persona, quien la modera y un admin de VICINO", async () => {
      const comunidad = await nuevaComunidad(db, ana);
      await nuevoMiembro(db, comunidad, beto);
      await nuevoMiembro(db, comunidad, caro);
      const LEER = `select user_id from public.community_members where community_id = '${comunidad}' and user_id = $1`;
      assert.deepEqual(await quienesVen(LEER, beto), ["ana", "beto", "admin"]);
      await nuevoMiembro(db, comunidad, caro, "moderator");
      assert.deepEqual(await quienesVen(LEER, beto), ["ana", "beto", "caro", "admin"]);
    });

    await prueba("una solicitud para entrar la leen quien la hizo y un admin; quien modera usa su cola", async () => {
      const privada = await nuevaComunidad(db, ana, { privada: true });
      const id = (await db.query<{ id: string }>(
        "insert into public.community_join_requests (community_id, user_id) values ($1, $2) returning id", [privada, beto],
      )).rows[0]?.id ?? "";
      assert.deepEqual(await quienesVen("select id from public.community_join_requests where id = $1", id), ["beto", "admin"]);
    });

    await prueba("la cola de solicitudes la ve quien administra o modera esa comunidad", async () => {
      const privada = await nuevaComunidad(db, ana, { privada: true });
      const [miembro, espera] = [await nuevoPerfil(db), await nuevoPerfil(db)];
      await nuevoMiembro(db, privada, beto, "moderator");
      await nuevoMiembro(db, privada, miembro);
      await db.query("insert into public.community_join_requests (community_id, user_id) values ($1, $2)", [privada, espera]);
      const COLA = "select user_id from public.solicitudes_de_comunidad($1)";
      assert.deepEqual(await quienesVen(COLA, privada), ["ana", "beto"]);
      for (const quien of [miembro, espera]) assert.equal(await leContesta(quien, COLA, [privada]), false);
    });

    await prueba("en una comunidad manda quien la administra o la modera; el equipo de VICINO solo quita, cancela, elimina y verifica", async () => {
      const publica = await nuevaComunidad(db, ana);
      const privada = await nuevaComunidad(db, ana, { privada: true });
      const [miembro, otro, espera, otroQueModera] = [
        await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
      ];
      for (const comunidad of [publica, privada]) {
        await nuevoMiembro(db, comunidad, beto, "moderator");
        await nuevoMiembro(db, comunidad, miembro);
      }
      await nuevoMiembro(db, publica, otro);
      await nuevoMiembro(db, publica, otroQueModera, "moderator");
      const evento = await nuevoEvento(db, ana, publica);
      const suya = await nuevaPublicacion(db, publica, miembro);
      const deAna = await nuevaPublicacion(db, publica, ana);
      const solicitud = (await db.query<{ id: string }>(
        "insert into public.community_join_requests (community_id, user_id) values ($1, $2) returning id", [privada, espera],
      )).rows[0]?.id;
      const MANDO: Persona[] = ["ana", "beto"];
      // Ana la administra, Beto la modera y Caro no es parte. Al final, si puede quien solo es miembro.
      const ACCIONES: Array<[string, unknown[], Persona[], boolean]> = [
        ["publicar_en_comunidad($1, 'Hola')", [publica], MANDO, true],
        ["resolver_solicitud_union($1, true)", [solicitud], MANDO, false],
        ["expulsar_miembro_comunidad($1, $2, true)", [publica, otro], MANDO, false],
        ["crear_invitacion_comunidad($1)", [publica], MANDO, false],
        ["crear_evento_comunidad($1, 'Junta', now() + interval '3 days', 'Parque')", [publica], MANDO, false],
        ["fijar_publicacion_comunidad($1, true)", [suya], MANDO, false],
        ["numeros_de_mi_comunidad($1)", [publica], MANDO, false],
        ["cancelar_evento_comunidad($1)", [evento.id], [...MANDO, "moderador", "admin"], false],
        ["expulsar_miembro_comunidad($1, $2, true)", [publica, otroQueModera], ["ana"], false],
        ["pasar_mando_comunidad($1, $2)", [publica, otro], ["ana"], false],
        ["nombrar_moderador_comunidad($1, $2)", [publica, otro], ["ana"], false],
        ["quitar_moderador_comunidad($1, $2)", [publica, beto], ["ana"], false],
        ["editar_visibilidad_comunidad($1, true)", [publica], ["ana"], false],
        ["eliminar_publicacion_comunidad($1)", [suya], [...MANDO, "moderador", "admin"], true],
        ["eliminar_publicacion_comunidad($1)", [deAna], [...MANDO, "moderador", "admin"], false],
        ["archivar_comunidad($1)", [publica], ["ana", "admin"], false],
        ["verificar_comunidad_organizador($1, true)", [publica], ["admin"], false],
      ];
      for (const [accion, valores, pueden, tambienUnMiembro] of ACCIONES) {
        const sql = `select public.${accion}`;
        assert.deepEqual(await quienesVen(sql, ...valores), pueden, accion);
        assert.equal(await leContesta(miembro, sql, valores), tambienUnMiembro, `${accion}, un miembro`);
      }
    });

    await prueba("nadie escribe directo en las tablas de comunidades, tampoco un admin", async () => {
      const comunidad = await nuevaComunidad(db, ana);
      for (const quien of Object.keys(PERSONAS) as Persona[]) {
        await como(quien, async () => {
          await rechaza(db, "update public.communities set nombre = 'x' where id = $1", [comunidad], "42501", /permission denied/);
          await rechaza(db, "insert into public.community_members (community_id, user_id) values ($1, $2)", [comunidad, caro],
            "42501", /permission denied/);
          await rechaza(db, "insert into public.community_posts (community_id, author_id, cuerpo) values ($1, $2, 'x')", [comunidad, ana],
            "42501", /permission denied/);
        });
      }
    });

    await check("el documento cita pruebas que existen", async () => {
      const documento = await leerDelRepo("docs/QUIEN-PUEDE-QUE.md");
      const pruebas = [...documento.matchAll(/^\| (\w\d+) \| `([^`]+)` \| «(.+)» \|$/gm)];
      const claves = new Set(pruebas.map(([, clave]) => clave));
      assert.ok(pruebas.length > 20 && claves.size === pruebas.length, `${pruebas.length} pruebas en la lista`);
      for (const [, clave, archivo, nombre] of pruebas) {
        assert.ok((await leerDelRepo(archivo ?? "")).includes(nombre ?? ""), `${clave}: ${archivo} ya no trae «${nombre}»`);
      }
      const citadas = new Set([...documento.matchAll(/· ((?:\w\d+(?:, )?)+)/g)].flatMap(([, lista]) => (lista ?? "").split(", ")));
      assert.deepEqual([...citadas].sort(), [...claves].sort());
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
