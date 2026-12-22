/**
 * La baja de una cuenta conserva los reportes que mando, sin la persona
 * (20261221204500_baja_conserva_reportes.sql).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Corre el
 * delete_user_data vigente (20261217090500) sobre el arnes de comunidades y las
 * migraciones reales de reports y critical_reports.
 *
 *   pnpm exec tsx --test scripts/test-baja-conserva-reportes-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import {
  comoUsuario, crearBaseConOrganizadores, darRol, esperaError, extraerFuncion, nuevoPerfil,
} from "./lib/pglite-comunidades";

const raiz = fileURLToPath(new URL("../", import.meta.url));
const MIGRACION = "supabase/migrations/20261221204500_baja_conserva_reportes.sql";
const REVERSION = "docs/rollback/20261221204500_baja_conserva_reportes_rollback.sql";
const leer = (archivo: string): Promise<string> => readFile(path.join(raiz, archivo), "utf8");
const migracion = (nombre: string): Promise<string> => leer(`supabase/migrations/${nombre}`);

/** Lo que el arnes de comunidades no trae y las migraciones de moderacion dan por hecho. */
const PREVIO = `
  create function public.handle_updated_at() returns trigger language plpgsql as
    $$ begin new.updated_at = now(); return new; end $$;
  alter table public.reviews
    add column visible boolean not null default true,
    add column reportada boolean not null default false,
    add column motivo_reporte text;
  create table public.audit_log (
    id uuid primary key default gen_random_uuid(), actor_id uuid, action text not null,
    created_at timestamptz not null default now()
  );
  -- Las dos piezas de Pago al recibir que llama delete_user_data: tienen su propia prueba.
  create function public.pagos_bloquea_baja(p_user uuid) returns boolean language sql as $$ select false $$;
  create function public.pagos_anonimizar_usuario(p_user uuid) returns integer language sql as $$ select 0 $$;
`;

/**
 * auto_hide_on_threshold tal cual esta en su migracion, comentarios incluidos: la migracion que se prueba
 * compara su md5, y extraerFuncion deja en blanco las lineas de comentario.
 */
function umbralTalCual(sql: string): string {
  const inicio = sql.indexOf("CREATE OR REPLACE FUNCTION public.auto_hide_on_threshold()");
  const cierre = "$function$;";
  const fin = sql.indexOf(cierre, inicio);
  assert.ok(inicio >= 0 && fin > inicio, "no encontre auto_hide_on_threshold en 20260912220000");
  return sql.slice(inicio, fin + cierre.length);
}

function funcionDe(sql: string, nombre: string): string {
  const cuerpo = extraerFuncion(sql, nombre);
  if (cuerpo === null) throw new Error(`no encontre ${nombre}`);
  return cuerpo;
}

/** La base como esta antes de esta migracion: tablas, politicas y funciones vigentes de reports. */
async function baseAnterior(): Promise<PGlite> {
  const db = await crearBaseConOrganizadores();
  await db.exec(PREVIO);

  // 20260429120000 entera, menos la seccion 3: user_blocks ya esta en el arnes.
  const reportes = await migracion("20260429120000_moderation_reports.sql");
  const [hastaReports, resto] = reportes.split("-- 3. Tabla user_blocks");
  const [, desdeIsHidden] = (resto ?? "").split("-- 4. Agregar is_hidden");
  assert.ok(hastaReports && desdeIsHidden, "20260429120000 ya no tiene las secciones 3 y 4");
  await db.exec(hastaReports);
  await db.exec(`-- 4. ${desdeIsHidden}`);

  // Las politicas de reports: como nacieron (20260429120001) y como quedaron (20260602000001).
  await db.exec("alter table public.reports enable row level security;");
  const nacen = [...(await migracion("20260429120001_moderation_rls.sql"))
    .matchAll(/CREATE POLICY "[^"]+"\s+ON public\.reports[\s\S]*?;/g)].map((m) => m[0]);
  const quedan = [...(await migracion("20260602000001_optimize_rls_performance.sql"))
    .matchAll(/ALTER POLICY "[^"]+" ON public\.reports[\s\S]*?;/g)].map((m) => m[0]);
  assert.equal(nacen.length, 4, "politicas de reports al nacer");
  assert.equal(quedan.length, 4, "politicas de reports vigentes");
  for (const politica of [...nacen, ...quedan]) await db.exec(politica);

  await db.exec(await migracion("20260429120003_csam_critical_reports.sql"));
  await db.exec(await migracion("20260429120004_immutable_audit_logs.sql"));
  await db.exec(await migracion("20260912210000_comunidades_report_target.sql"));
  const moderacion = await migracion("20260912220000_comunidades_moderacion.sql");
  await db.exec(umbralTalCual(moderacion));
  await db.exec(funcionDe(moderacion, "public.handle_child_safety_report"));
  await db.exec(funcionDe(await migracion("20261217090500_pagos_cambios_venta_y_chat.sql"), "public.delete_user_data"));
  return db;
}

async function aplicar(db: PGlite, archivo = MIGRACION): Promise<void> {
  const sql = await leer(archivo);
  await db.transaction(async (tx) => { await tx.exec(sql); });
}

async function baseConMigracion(): Promise<PGlite> {
  const db = await baseAnterior();
  await aplicar(db);
  return db;
}

/** La baja como la hace delete-account: primero los datos, despues la cuenta de Auth. */
async function darDeBaja(db: PGlite, usuario: string): Promise<void> {
  const { rows } = await comoUsuario(db, null,
    () => db.query<{ r: { success: boolean } }>("select public.delete_user_data($1) as r", [usuario]), "service_role");
  assert.equal(rows[0]?.r.success, true);
  await db.query("delete from auth.users where id = $1", [usuario]);
}

interface Reporte {
  id: string; reporter_id: string | null; target_type: string; target_id: string;
  reason: string; description: string | null; status: string;
}

/** Un reporte como lo manda /api/reports: las mismas cinco columnas, con la sesion de quien reporta. */
async function reportar(
  db: PGlite, quien: string, tipo: string, objetivo: string, motivo = "spam",
): Promise<string> {
  const { rows } = await comoUsuario(db, quien, () => db.query<{ id: string }>(
    `insert into public.reports (reporter_id, target_type, target_id, reason, description)
     values ($1, $2, $3, $4, $5) returning id`,
    [quien, tipo, objetivo, motivo, `texto de ${motivo}`],
  ));
  return rows[0]!.id;
}
async function reporte(db: PGlite, id: string): Promise<Reporte | undefined> {
  const { rows } = await db.query<Reporte>(
    `select id, reporter_id, target_type::text, target_id, reason::text, description, status::text
       from public.reports where id = $1`, [id]);
  return rows[0];
}
async function anuncio(db: PGlite, dueno: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.products_services (creador_id) values ($1) returning id", [dueno]);
  return rows[0]!.id;
}
async function oculto(db: PGlite, id: string): Promise<boolean> {
  const { rows } = await db.query<{ is_hidden: boolean }>(
    "select is_hidden from public.products_services where id = $1", [id]);
  return rows[0]!.is_hidden;
}
async function cuantos(db: PGlite, sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params);
  return rows[0]!.n;
}
const visiblesPara = async (db: PGlite, quien: string | null): Promise<string[]> => {
  const { rows } = await comoUsuario(db, quien,
    () => db.query<{ id: string }>("select id from public.reports order by created_at, id"));
  return rows.map((r) => r.id);
};

test("antes de la migracion, quien reporto por seguridad infantil no termina su baja", async () => {
  const db = await baseAnterior();
  const [persona, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  await reportar(db, persona, "listing", await anuncio(db, vendedor), "child_safety");
  await esperaError(darDeBaja(db, persona), /critical_reports cannot be deleted/);
  assert.equal(await cuantos(db, "public.profiles where id = $1", [persona]), 0, "los datos ya se borraron");
  assert.equal(await cuantos(db, "auth.users where id = $1", [persona]), 1, "y la cuenta sigue viva");
  await db.close();
});

test("quien reporto por seguridad infantil termina su baja y el reporte critico se queda, sin la persona", async () => {
  const db = await baseConMigracion();
  const [persona, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const objetivo = await anuncio(db, vendedor);
  const id = await reportar(db, persona, "listing", objetivo, "child_safety");
  const criticoDe = () => db.query("select id, report_id, created_at, notes from public.critical_reports where report_id = $1", [id]);
  const antes = (await criticoDe()).rows;
  assert.equal(antes.length, 1);

  await darDeBaja(db, persona);

  assert.equal(await cuantos(db, "auth.users where id = $1", [persona]), 0);
  assert.deepEqual(await reporte(db, id), {
    id, reporter_id: null, target_type: "listing", target_id: objetivo,
    reason: "child_safety", description: "texto de child_safety", status: "pending",
  });
  assert.deepEqual((await criticoDe()).rows, antes, "la fila critica no cambia");
  assert.equal(await cuantos(db, "public.reports t where position($1 in t::text) > 0", [persona]), 0,
    "en el reporte no queda ningun rastro del id de la persona");
  await db.close();
});

test("los demas reportes tambien se quedan, y la baja solo suelta los de esa persona", async () => {
  const db = await baseConMigracion();
  const [persona, otra, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const objetivo = await anuncio(db, vendedor);
  const suyo = await reportar(db, persona, "listing", objetivo);
  const suyoDePersona = await reportar(db, persona, "user", vendedor, "harassment");
  const ajeno = await reportar(db, otra, "listing", objetivo);
  await db.query("update public.reports set status = 'dismissed' where id = $1", [suyoDePersona]);

  await darDeBaja(db, persona);

  assert.equal((await reporte(db, suyo))?.reporter_id, null);
  assert.equal((await reporte(db, suyo))?.status, "pending", "lo pendiente sigue pendiente de revisar");
  assert.equal((await reporte(db, suyoDePersona))?.reporter_id, null);
  assert.equal((await reporte(db, suyoDePersona))?.status, "dismissed");
  assert.equal((await reporte(db, ajeno))?.reporter_id, otra);
  await db.close();
});

test("dos personas que reportaron lo mismo se dan de baja sin chocar con la restriccion unica", async () => {
  const db = await baseConMigracion();
  const [una, dos, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const objetivo = await anuncio(db, vendedor);
  await reportar(db, una, "listing", objetivo);
  await reportar(db, dos, "listing", objetivo);
  await darDeBaja(db, una);
  await darDeBaja(db, dos);
  assert.equal(await cuantos(db, "public.reports where target_id = $1 and reporter_id is null", [objetivo]), 2);
  await db.close();
});

test("la restriccion unica sigue frenando a una persona viva que reporta dos veces lo mismo", async () => {
  const db = await baseConMigracion();
  const [persona, otra, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const objetivo = await anuncio(db, vendedor);
  await reportar(db, otra, "listing", objetivo);
  await darDeBaja(db, otra);
  await reportar(db, persona, "listing", objetivo);
  await esperaError(reportar(db, persona, "listing", objetivo), /reports_reporter_target_unique/, "23505");
  await esperaError(reportar(db, persona, "user", persona), /reports_no_self_user_target/, "23514");
  await db.close();
});

test("un reporte sin persona no lo ve ninguna cuenta, solo admin y moderador", async () => {
  const db = await baseConMigracion();
  const [persona, otra, vendedor, admin, moderador] = [
    await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
  ];
  await darRol(db, admin, "admin");
  await darRol(db, moderador, "moderator");
  const objetivo = await anuncio(db, vendedor);
  const suelto = await reportar(db, persona, "listing", objetivo, "child_safety");
  const propio = await reportar(db, otra, "listing", objetivo);
  assert.deepEqual(await visiblesPara(db, persona), [suelto], "mientras existe, ve el suyo");

  await darDeBaja(db, persona);

  // Un token que aun no caduca, de la cuenta ya borrada.
  assert.deepEqual(await visiblesPara(db, persona), []);
  assert.deepEqual(await visiblesPara(db, null), [], "una sesion sin identidad tampoco");
  assert.deepEqual(await visiblesPara(db, vendedor), [], "ni la persona reportada");
  assert.deepEqual(await visiblesPara(db, otra), [propio]);
  assert.deepEqual((await visiblesPara(db, admin)).sort(), [suelto, propio].sort());
  assert.deepEqual((await visiblesPara(db, moderador)).sort(), [suelto, propio].sort());
  await db.close();
});

test("nadie puede mandar un reporte sin persona ni a nombre de otra", async () => {
  const db = await baseConMigracion();
  const [persona, otra, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const objetivo = await anuncio(db, vendedor);
  const mandar = (reporterId: string | null) => comoUsuario(db, persona, () => db.query(
    "insert into public.reports (reporter_id, target_type, target_id, reason) values ($1, 'listing', $2, 'spam')",
    [reporterId, objetivo]));
  await esperaError(mandar(null), /row-level security/, "42501");
  await esperaError(mandar(otra), /row-level security/, "42501");
  assert.equal(await cuantos(db, "public.reports"), 0);
  await db.close();
});

test("el ocultado automatico sigue pidiendo tres personas con cuenta", async () => {
  const db = await baseConMigracion();
  const vendedor = await nuevoPerfil(db);
  const objetivo = await anuncio(db, vendedor);
  // La misma persona que reporta, se da de baja y vuelve no suma: antes la baja borraba su reporte.
  for (let i = 0; i < 3; i++) {
    const paso = await nuevoPerfil(db);
    await reportar(db, paso, "listing", objetivo);
    await darDeBaja(db, paso);
  }
  await reportar(db, await nuevoPerfil(db), "listing", objetivo);
  await reportar(db, await nuevoPerfil(db), "listing", objetivo);
  assert.equal(await oculto(db, objetivo), false, "dos personas vivas no bastan");
  await reportar(db, await nuevoPerfil(db), "listing", objetivo);
  assert.equal(await oculto(db, objetivo), true, "tres si");
  await db.close();
});

test("seguridad infantil sigue ocultando al primer reporte", async () => {
  const db = await baseConMigracion();
  const objetivo = await anuncio(db, await nuevoPerfil(db));
  await reportar(db, await nuevoPerfil(db), "listing", objetivo, "child_safety");
  assert.equal(await oculto(db, objetivo), true);
  assert.equal(await cuantos(db, "public.critical_reports"), 1);
  await db.close();
});

test("los reportes criticos siguen sin poderse borrar, tambien despues de la baja", async () => {
  const db = await baseConMigracion();
  const persona = await nuevoPerfil(db);
  const id = await reportar(db, persona, "listing", await anuncio(db, await nuevoPerfil(db)), "child_safety");
  await darDeBaja(db, persona);
  await esperaError(db.query("delete from public.critical_reports"), /critical_reports cannot be deleted/);
  await esperaError(db.query("delete from public.reports where id = $1", [id]), /critical_reports cannot be deleted/);
  await db.close();
});

test("la migracion solo cambia la llave, la columna y el conteo del umbral, y se puede correr dos veces", async () => {
  const db = await baseAnterior();
  const foto = async (): Promise<Record<string, string[]>> => {
    const lineas = async (sql: string) => (await db.query<{ l: string }>(sql)).rows.map((r) => r.l);
    return {
      restricciones: await lineas(`select conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) as l
        from pg_constraint where conrelid in ('public.reports'::regclass, 'public.critical_reports'::regclass) order by 1`),
      columnas: await lineas(`select attname || ' ' || attnotnull as l from pg_attribute
        where attrelid = 'public.reports'::regclass and attnum > 0 order by attnum`),
      politicas: await lineas(`select policyname || cmd || coalesce(qual, '') || coalesce(with_check, '') as l
        from pg_policies where tablename in ('reports', 'critical_reports') order by 1`),
      // De tabla y por columna: los segundos los lleva 20261221190500, y un permiso colado aqui no se veria.
      permisos: await lineas(`select 'tabla ' || coalesce(relacl::text, '') as l from pg_class where oid = 'public.reports'::regclass
        union all select attname || ' ' || attacl::text from pg_attribute
        where attrelid = 'public.reports'::regclass and attacl is not null order by 1`),
      disparadores: await lineas(`select pg_get_triggerdef(oid) || tgenabled::text as l from pg_trigger
        where tgrelid in ('public.reports'::regclass, 'public.critical_reports'::regclass) and not tgisinternal order by 1`),
      funciones: await lineas(`select proname || ' ' || md5(pg_get_functiondef(oid)) || coalesce(proacl::text, '') as l from pg_proc
        where pronamespace = 'public'::regnamespace and proname in ('auto_hide_on_threshold', 'handle_child_safety_report',
          'block_critical_reports_delete', 'protect_critical_reports_audit_trail', 'delete_user_data') order by 1`),
    };
  };
  const antes = await foto();
  await aplicar(db);
  const despues = await foto();
  assert.deepEqual(despues.politicas, antes.politicas);
  assert.deepEqual(despues.permisos, antes.permisos);
  assert.deepEqual(despues.disparadores, antes.disparadores);
  const cambios = (clave: string) => despues[clave]!.filter((l) => !antes[clave]!.includes(l));
  assert.deepEqual(cambios("restricciones"), [
    "reports reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE SET NULL",
  ]);
  assert.deepEqual(cambios("columnas"), ["reporter_id false"]);
  assert.equal(cambios("funciones").length, 1);
  assert.match(cambios("funciones")[0]!, /^auto_hide_on_threshold /);
  await aplicar(db);
  assert.deepEqual(await foto(), despues, "correrla otra vez no cambia nada");

  // Y la reversion, sin reportes sueltos, deja todo como estaba.
  await db.exec(await leer(REVERSION));
  assert.deepEqual(await foto(), antes);
  await db.close();
});

test("la reversion no borra ni pierde reportes sueltos: deja la columna anulable y lo dice", async () => {
  const db = await baseConMigracion();
  const persona = await nuevoPerfil(db);
  const id = await reportar(db, persona, "listing", await anuncio(db, await nuevoPerfil(db)), "child_safety");
  await darDeBaja(db, persona);
  const avisos: string[] = [];
  await db.exec(await leer(REVERSION), { onNotice: (n) => { avisos.push(n.message ?? ""); } });
  assert.equal((await reporte(db, id))?.reporter_id, null, "el reporte sigue ahi");
  assert.ok(avisos.some((a) => /1 reporte/.test(a)), JSON.stringify(avisos));
  await db.close();
});

test("si auto_hide_on_threshold no es la que se conoce, la migracion no la pisa y no cambia nada", async () => {
  const db = await baseAnterior();
  await db.exec(`create or replace function public.auto_hide_on_threshold() returns trigger language plpgsql
    security definer set search_path to 'public' as $$ begin return new; end $$;`);
  await esperaError(aplicar(db), /auto_hide_on_threshold/);
  assert.equal(await cuantos(db, `pg_constraint where conname = 'reports_reporter_id_fkey' and confdeltype = 'c'`), 1);
  await db.close();
});

test("si algo no queda como debe, la comprobacion final de la migracion lo deshace todo", async () => {
  const sql = await leer(MIGRACION);
  const sin = (trozo: string, otro = ""): string => {
    assert.equal(sql.split(trozo).length, 2, `«${trozo}» aparece una sola vez`);
    return sql.replace(trozo, otro);
  };
  const casos: [string, RegExp][] = [
    [sin("REFERENCES auth.users(id) ON DELETE SET NULL;", "REFERENCES auth.users(id) ON DELETE CASCADE;"), /reports_reporter_id_fkey quedo como/],
    [sin("ALTER TABLE public.reports ALTER COLUMN reporter_id DROP NOT NULL;"), /sigue siendo NOT NULL/],
    [sin("AND reporter_id IS NOT NULL"), /no quedo con el cuerpo/],
    [`alter table public.critical_reports disable trigger trg_critical_reports_no_delete;\n${sql}`, /esta apagado/],
    [`alter table public.reports disable row level security;\n${sql}`, /sin RLS/],
  ];
  for (const [mutada, mensaje] of casos) {
    const db = await baseAnterior();
    await esperaError(db.transaction(async (tx) => { await tx.exec(mutada); }), mensaje);
    assert.equal(await cuantos(db, `pg_constraint where conname = 'reports_reporter_id_fkey' and confdeltype = 'c'`), 1);
    assert.equal(await cuantos(db, `pg_class where oid = 'public.reports'::regclass and relrowsecurity`), 1);
    await db.close();
  }
});
