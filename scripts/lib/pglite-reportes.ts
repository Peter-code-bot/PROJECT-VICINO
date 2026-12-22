/**
 * Lo que el arnes de moderacion deja fuera y tocan los reportes: el correo de
 * aviso de cada uno.
 *
 * Sale de la migracion que lo escribio; a mano van la cola de pg_net (aqui una
 * tabla: nada sale a la red) y un Vault con un secreto inventado.
 */
import type { PGlite } from "@electric-sql/pglite";
import { crearBaseModeracion, leerDelRepo } from "./pglite-moderacion";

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

const CORREO = "supabase/migrations/20260826070000_report_notifier_prod_url_and_vault_secret.sql";

/** El arnes de moderacion, con el correo de los reportes. */
export async function crearBaseDeReportes(): Promise<PGlite> {
  const correo = await leerDelRepo(CORREO);
  const db = await crearBaseModeracion();
  try {
    await db.exec(COLA_DE_CORREO);
    await db.exec(correo);
    return db;
  } catch (error) {
    await db.close();
    const detalle = error instanceof Error ? error.message : String(error);
    throw new Error(`Arnes de reportes: fallo el correo: ${detalle}`, { cause: error });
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
