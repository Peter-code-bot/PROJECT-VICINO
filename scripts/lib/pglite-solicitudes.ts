/**
 * Arnés PGlite de solicitudes: el de moderación más las solicitudes, sus categorías y sus ofertas.
 *
 * Las tablas, sus políticas y sus permisos salen de las migraciones que los crearon, no de una copia. Llega hasta
 * 20261222210000: lo que viene después lo aplica cada prueba.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario } from "./pglite-comunidades";
import { aplicar, crearBaseModeracion, leerDelRepo } from "./pglite-moderacion";

/** Un trozo de una migración, o falla diciendo cuál se movió. */
function tramo(sql: string, desde: string, hasta: string): string {
  const inicio = sql.indexOf(desde);
  const fin = sql.indexOf(hasta, inicio);
  assert.ok(inicio >= 0 && fin >= 0, `ya no está en la migración: ${desde}`);
  return sql.slice(inicio, fin + hasta.length);
}

export async function crearBaseSolicitudes(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const solicitudes = await leerDelRepo("supabase/migrations/20260710000001_purchase_requests.sql");
  const suspension = await leerDelRepo("supabase/migrations/20260912120000_suspension_impide_escribir.sql");
  const columnas = await leerDelRepo("supabase/migrations/20260827130000_lo_que_el_cliente_no_deberia_ver_ni_escribir.sql");
  const internas = await leerDelRepo("supabase/migrations/20261102120000_cuentas_internas.sql");
  const moderacion = await leerDelRepo("supabase/migrations/20260429120001_moderation_rls.sql");
  const bloqueos = await leerDelRepo("supabase/migrations/20260912100000_bloqueo_bidireccional_desde_helper.sql");
  for (const sql of [
    "create table if not exists public.categories (id uuid primary key);",
    // La base de moderacion no trae que perfiles ve cada quien, y las reglas de una solicitud lo preguntan.
    "grant select (id, is_hidden) on public.profiles to anon, authenticated;",
    tramo(moderacion, 'CREATE POLICY "block_aware_profiles_select"', "\n  );\n"),
    tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );\n"),
    tramo(solicitudes, "DO $$ BEGIN\n  CREATE TYPE request_status", "END $$;"),
    tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_requests (", "\n);").replace("geography(POINT, 4326)", "public.geography"),
    tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_request_categories (", "\n);"),
    tramo(solicitudes, "CREATE TABLE IF NOT EXISTS request_responses (", "\n);"),
    "grant select, insert, update, delete on public.purchase_requests, public.purchase_request_categories, public.request_responses to anon, authenticated;",
    tramo(solicitudes, "ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY;", "ON request_responses\n  FOR DELETE USING (seller_id = auth.uid());"),
    tramo(suspension, 'alter policy "purchase_requests_insert"', "-- 4. reviews"),
    tramo(columnas, "REVOKE INSERT, UPDATE, DELETE ON public.purchase_requests FROM anon;", "ON public.purchase_requests TO anon, authenticated;"),
    tramo(internas, "DROP POLICY IF EXISTS purchase_requests_select", "\n  );\n"),
  ]) await db.exec(sql);
  await aplicar(db, "supabase/migrations/20261222210000_editar_oferta_como_ofertar.sql");
  return db;
}

export const FIRMA_DE_PUBLICAR = "(uuid,text,float8,float8,text[],text,numeric,text,integer)";

/** La de arriba como quedó después de 20261231002600, con la función que publica. */
export async function crearBaseQuePublica(): Promise<PGlite> {
  const db = await crearBaseSolicitudes();
  await aplicar(db, "supabase/migrations/20261231000100_solicitudes_para_quien_oferto.sql");
  await aplicar(db, "supabase/migrations/20261231002100_una_solicitud_solo_se_cierra.sql");
  const publicar = await leerDelRepo("supabase/migrations/20261014054632_solicitudes_categorias_atomicas_feed.sql");
  await db.exec(`
    alter table public.categories add column if not exists slug text, add column if not exists nombre text, add column if not exists activo boolean default true;
    insert into public.categories (id, slug, nombre, activo) values (gen_random_uuid(), 'hogar', 'Hogar', true);
    ${tramo(publicar, "CREATE TABLE IF NOT EXISTS vicino_guard.request_creation_operations(",
      `GRANT EXECUTE ON FUNCTION public.create_purchase_request_v2${FIRMA_DE_PUBLICAR} TO authenticated;`)}
    alter policy purchase_requests_insert on public.purchase_requests with check (
      (select auth.uid()) is not null and buyer_id = (select auth.uid()) and not (select vicino_guard.cuenta_suspendida()));
    alter policy prc_insert on public.purchase_request_categories with check (
      (select auth.uid()) is not null and exists (select 1 from public.purchase_requests pr
        where pr.id = purchase_request_categories.request_id and pr.buyer_id = (select auth.uid())));`);
  return db;
}

/** Lo que manda «Publicar solicitud»: el id de la operación y el título. */
export const PUBLICAR = "select public.create_purchase_request_v2($1, $2, 19.04, -98.2, array['hogar'], 'De madera', 300, null, 72) as id";

/** Una solicitud abierta, en el centro de Puebla. */
export async function nuevaSolicitud(db: PGlite, dueno: string, titulo = "Busco silla"): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into public.purchase_requests (id, buyer_id, title, ubicacion_geo, expires_at)
     values ($1, $2, $3, point(-98.2, 19.04)::public.geography, now() + interval '3 days')`,
    [id, dueno, titulo],
  );
  return id;
}

/** Como lo manda la página: escribe la oferta y pide de vuelta lo que guardó. */
export const ofertar = (db: PGlite, quien: string, solicitud: string, texto = "Te la llevo hoy") =>
  comoUsuario(db, quien, async () => (await db.query<{ message_offer: string }>(
    "insert into public.request_responses (request_id, seller_id, message_offer, price_offer) values ($1, $2, $3, 450) returning message_offer",
    [solicitud, quien, texto])).rows);

/** De quién son las ofertas que esa persona alcanza a leer en una solicitud. */
export const ofertasQueLee = (db: PGlite, quien: string | null, solicitud: string) =>
  comoUsuario(db, quien, async () => (await db.query<{ seller_id: string }>(
    "select seller_id from public.request_responses where request_id = $1 order by created_at", [solicitud])).rows.map((f) => f.seller_id),
  quien ? "authenticated" : "anon");
