/**
 * Lo que el arnes de moderacion deja fuera y tocan los reportes: el correo de
 * aviso de cada uno y las politicas y permisos de reviews.
 *
 * El correo sale de la migracion que lo escribio; a mano van la cola de pg_net
 * (aqui una tabla: nada sale a la red) y un Vault con un secreto inventado. Las
 * politicas de reviews salen de la ultima migracion que toco cada una; sus permisos
 * son los de produccion, leidos el 22-dic-2026, porque no todos salen de una migracion.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { crearBaseModeracion, leerDelRepo } from "./pglite-moderacion";

const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);

async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = (await migracion(archivo)).match(patron);
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

const COLA_DE_CORREO = `
create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
insert into vault.decrypted_secrets values ('webhook_secret', 'inventado-para-la-prueba');

create schema net;
create table net.cola (id bigint generated always as identity, url text, cuerpo jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}',
                              headers jsonb default '{}', timeout_milliseconds integer default 5000)
returns bigint language sql
  as $$ insert into net.cola (url, cuerpo) values (url, body) returning id $$;
`;

const COLUMNAS_DE_VENTA_Y_RESENA = `
alter table public.sale_confirmations
  add column product_id uuid,
  add column status     sale_status not null default 'pending_confirmation';
alter table public.reviews
  add column sale_confirmation_id uuid,
  add column review_type     review_type not null default 'buyer_to_seller',
  add column rating          integer not null default 5,
  add column comentario      text,
  add column fotos           text[] default '{}',
  add column respuesta       text,
  add column respuesta_fecha timestamptz,
  add column origen          text not null default 'venta';
alter table public.reviews enable row level security;
alter table public.sale_confirmations enable row level security;
create policy "de prueba: las partes ven su venta" on public.sale_confirmations for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id));
create policy "de prueba: los perfiles a la vista" on public.profiles for select to authenticated using (not is_hidden);
grant select on public.sale_confirmations, public.profiles, public.user_roles to authenticated;
`;

const PERMISOS_DE_RESENAS = `
grant select on public.reviews to anon, authenticated;
grant delete on public.reviews to authenticated;
grant insert (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating, comentario, fotos)
  on public.reviews to authenticated;
grant update (respuesta, respuesta_fecha) on public.reviews to authenticated;
`;

/** Lo que se carga, en orden. Cada pieza dice de que migracion sale. */
async function piezas(): Promise<Array<[string, string]>> {
  const enums = "20260320000001_extensions_enums.sql";
  const resenas = "20260320000008_reviews.sql";
  const rendimiento = "20260602000001_optimize_rls_performance.sql";
  return [
    ["la cola de correo", COLA_DE_CORREO],
    ["el correo de cada reporte", await migracion("20260826070000_report_notifier_prod_url_and_vault_secret.sql")],
    // El arnes de moderacion la carga sin comentarios, y hay quien compara su cuerpo entero.
    ["el ocultado a los 3, letra por letra", await trozo("20260912220000_comunidades_moderacion.sql",
      /CREATE OR REPLACE FUNCTION public\.auto_hide_on_threshold\(\)[\s\S]*?\$function\$;/)],

    ["sale_status", await trozo(enums, /CREATE TYPE sale_status AS ENUM[^;]*;/)],
    ["review_type", await trozo(enums, /CREATE TYPE review_type AS ENUM[^;]*;/)],
    ["las columnas de venta y resena", COLUMNAS_DE_VENTA_Y_RESENA],
    ["los roles propios", await trozo("20260320000002_profiles.sql", /CREATE POLICY "Users can view own roles"[\s\S]*?;/)],
    ["quien escribe una resena", await trozo(resenas,
      /CREATE POLICY "Participants can create reviews on completed sales"[\s\S]*?;/)],
    ["quien la responde", await trozo(resenas, /CREATE POLICY "Reviewed user can respond"[\s\S]*?;/)],
    ["la politica del admin", await trozo(resenas, /CREATE POLICY "Admin can manage reviews"[\s\S]*?;/)],
    ["quien la lee", await trozo("20260429120001_moderation_rls.sql",
      /CREATE POLICY "block_aware_reviews_select"[\s\S]*?;/)],
    ["la politica del admin, con sesion", await trozo(rendimiento,
      /ALTER POLICY "Admin can manage reviews" ON public\.reviews[\s\S]*?;/)],
    ["quien la responde, con sesion", await trozo(rendimiento,
      /ALTER POLICY "Reviewed user can respond" ON public\.reviews[\s\S]*?;/)],
    ["quien la lee, con bloqueos", await trozo("20260912100000_bloqueo_bidireccional_desde_helper.sql",
      /alter policy "block_aware_reviews_select" on public\.reviews[\s\S]*?;/)],
    ["quien la responde, sin suspendidos", await trozo("20260912120000_suspension_impide_escribir.sql",
      /alter policy "Reviewed user can respond" on public\.reviews[\s\S]*?;/)],
    ["quien la escribe, la vigente", await trozo("20261023010000_venta_chat_y_resenas_local.sql",
      /ALTER POLICY "Participants can create reviews on completed sales"[\s\S]*?;/)],
    ["los permisos de reviews", PERMISOS_DE_RESENAS],
  ];
}

/** El arnes de moderacion, con el correo de los reportes y las reglas de las resenas. */
export async function crearBaseDeReportes(): Promise<PGlite> {
  const cargar = await piezas();
  const db = await crearBaseModeracion();
  try {
    for (const [que, sql] of cargar) {
      try {
        await db.exec(sql);
      } catch (error) {
        const detalle = error instanceof Error ? error.message : String(error);
        throw new Error(`Arnes de reportes: fallo ${que}: ${detalle}`, { cause: error });
      }
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** Los reportes cuyo correo se puso en la cola, en orden. */
export async function correos(db: PGlite): Promise<string[]> {
  const { rows } = await db.query<{ reporte: string }>("select cuerpo->'record'->>'id' as reporte from net.cola order by id");
  return rows.map((fila) => fila.reporte);
}

/** Cambiar esa columna en las filas que diga `cuales` falla, hasta que se deshaga la transaccion. */
export async function fallaAlCambiar(db: PGlite, tabla: string, columna: string, cuales: string): Promise<void> {
  await db.exec(`
    create function public.fallo_simulado() returns trigger language plpgsql
      as $f$ begin raise exception 'fallo simulado' using errcode = '55P03'; end $f$;
    create trigger fallo_simulado before update of ${columna} on public.${tabla}
      for each row when (${cuales}) execute function public.fallo_simulado();`);
}

/** Una venta terminada entre dos personas. */
export async function nuevaVenta(db: PGlite, compra: string, vende: string): Promise<{ id: string; producto: string }> {
  const [id, producto] = [randomUUID(), randomUUID()];
  await db.query("insert into public.products_services (id, creador_id) values ($1, $2)", [producto, vende]);
  await db.query(
    "insert into public.sale_confirmations (id, buyer_id, seller_id, product_id, status) values ($1, $2, $3, $4, 'completed')",
    [id, compra, vende, producto],
  );
  return { id, producto };
}
