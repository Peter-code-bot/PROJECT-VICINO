// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Cerrar la solicitud propia (closePurchaseRequest, en apps/web/app/actions/purchase-request.ts)
// no trae migracion: se apoya en las reglas que ya habia. Aqui se comprueba que alcanzan, y que
// es verdad lo que la app dice antes de cerrarla.
//
// Las politicas, los permisos y las funciones salen de las migraciones que las crearon, no de
// una copia. PostGIS no corre en WASM: el lugar es un punto, como en test-request-sql.ts.
//
//   pnpm exec tsx scripts/test-cerrar-solicitud-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const deMigracion = async (archivo: string) =>
  (await readFile(new URL(`../supabase/migrations/${archivo}.sql`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PERSONAS = { duena: id(1), "quien oferto": id(2), "otra persona": id(3), suspendida: id(4) } as const;
type Persona = keyof typeof PERSONAS;
type Quien = Persona | "sin sesion" | "servidor";
const SILLA = id(101); // abierta, de la duena, con una oferta
const MESA = id(102); // vencida, de la duena
const CAMA = id(103); // abierta, de la cuenta suspendida

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const solicitudes = await deMigracion("20260710000001_purchase_requests");
  const perfiles = await deMigracion("20260320000002_profiles");
  const reportes = await deMigracion("20260429120000_moderation_reports");
  const moderacion = await deMigracion("20260429120001_moderation_rls");
  const columnas = await deMigracion("20260827130000_lo_que_el_cliente_no_deberia_ver_ni_escribir");
  const bloqueos = await deMigracion("20260912100000_bloqueo_bidireccional_desde_helper");
  const suspension = await deMigracion("20260912120000_suspension_impide_escribir");
  const cobertura = await deMigracion("20260913160000_cobertura_de_operacion_en_la_base");
  const invitados = await deMigracion("20261004041500_home_guest_requests_communities_preview");
  const internas = await deMigracion("20261102120000_cuentas_internas");
  const cercanas = await deMigracion("20261206233000_solicitudes_cerca_sobre_la_celda_publica");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE DOMAIN public.geometry AS point; CREATE DOMAIN public.geography AS point;
    CREATE FUNCTION public.ST_MakePoint(float8, float8) RETURNS public.geometry IMMUTABLE LANGUAGE sql AS $$ SELECT point($1, $2)::public.geometry $$;
    CREATE FUNCTION public.ST_SetSRID(public.geometry, integer) RETURNS public.geometry IMMUTABLE LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION public.ST_X(public.geometry) RETURNS float8 IMMUTABLE LANGUAGE sql AS $$ SELECT ($1::point)[0] $$;
    CREATE FUNCTION public.ST_Y(public.geometry) RETURNS float8 IMMUTABLE LANGUAGE sql AS $$ SELECT ($1::point)[1] $$;
    CREATE FUNCTION public.ST_Distance(public.geography, public.geography) RETURNS float8 IMMUTABLE LANGUAGE sql AS $$ SELECT ($1::point <-> $2::point) * 111000 $$;
    CREATE FUNCTION public.ST_DWithin(public.geography, public.geography, float8) RETURNS boolean IMMUTABLE LANGUAGE sql AS $$ SELECT public.ST_Distance($1, $2) <= $3 $$;
    CREATE FUNCTION public.dentro_de_cobertura(float8, float8) RETURNS boolean IMMUTABLE LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE public.vicino_cobertura (clave text); INSERT INTO public.vicino_cobertura VALUES ('operacion');
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text, foto text, is_hidden boolean NOT NULL DEFAULT false);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE TABLE public.products_services (id uuid PRIMARY KEY);
    CREATE TABLE public.categories (id uuid PRIMARY KEY, slug text, nombre text);`);
  await db.exec(tramo(perfiles, "CREATE OR REPLACE FUNCTION has_role", "SECURITY DEFINER;"));
  await db.exec(tramo(reportes, "CREATE TABLE public.user_blocks (", "\n);"));
  await db.exec(tramo(moderacion, 'CREATE POLICY "block_aware_profiles_select"', "\n  );\n"));
  await db.exec(tramo(bloqueos, "create schema if not exists vicino_guard;", "vicino_guard.bloqueados_conmigo() to anon, authenticated;"));
  await db.exec(tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );\n"));
  await db.exec(tramo(suspension, "create or replace function vicino_guard.cuenta_suspendida()", "$function$;"));
  await db.exec(tramo(suspension, "revoke all on function vicino_guard.cuenta_suspendida()", "cuenta_suspendida() to anon, authenticated;"));
  await db.exec(tramo(solicitudes, "DO $$ BEGIN\n  CREATE TYPE request_status", "END $$;"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_requests (", "\n);").replace("geography(POINT, 4326)", "public.geography"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS purchase_request_categories (", "\n);"));
  await db.exec(tramo(solicitudes, "CREATE TABLE IF NOT EXISTS request_responses (", "\n);"));
  await db.exec(tramo(solicitudes, "ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY;", "ON request_responses\n  FOR DELETE USING (seller_id = auth.uid());"));
  await db.exec(tramo(suspension, 'alter policy "purchase_requests_insert"', "-- 4. reviews"));
  await db.exec(tramo(columnas, "REVOKE INSERT, UPDATE, DELETE ON public.purchase_requests FROM anon;", "ON public.purchase_requests TO anon, authenticated;"));
  await db.exec(tramo(internas, "DROP POLICY IF EXISTS purchase_requests_select", "\n  );\n"));
  await db.exec(tramo(invitados, "CREATE OR REPLACE FUNCTION public.home_guest_requests_preview(", "$function$;"));
  await db.exec(tramo(cercanas, "CREATE OR REPLACE FUNCTION public.feed_nearby_requests_v2(", "$function$;"));
  await db.exec(tramo(cercanas, "CREATE OR REPLACE FUNCTION public.nearby_request_categories(", "$function$;"));
  // Entera: antes de cambiar nada comprueba que estas reglas son las que estan en produccion.
  await db.exec(await deMigracion("20261222210000_editar_oferta_como_ofertar"));

  await db.exec(`
    INSERT INTO auth.users SELECT unnest(ARRAY['${Object.values(PERSONAS).join("','")}']::uuid[]);
    INSERT INTO public.profiles (id, nombre, is_hidden) SELECT id, 'Vecino', id = '${PERSONAS.suspendida}' FROM auth.users;
    INSERT INTO public.categories VALUES ('${id(201)}', 'hogar', 'Hogar');
    INSERT INTO public.purchase_requests (id, buyer_id, title, status, created_at, expires_at, ubicacion_geo) VALUES
      ('${SILLA}', '${PERSONAS.duena}', 'Busco silla', 'open', now() - interval '1 hour', now() + interval '3 days', point(-98.2, 19.04)),
      ('${MESA}', '${PERSONAS.duena}', 'Busco mesa', 'expired', now() - interval '4 days', now() - interval '1 day', point(-98.2, 19.04)),
      ('${CAMA}', '${PERSONAS.suspendida}', 'Busco cama', 'open', now() - interval '1 hour', now() + interval '3 days', point(-98.2, 19.04));
    INSERT INTO public.purchase_request_categories SELECT id, '${id(201)}' FROM public.purchase_requests;
    INSERT INTO public.request_responses (request_id, seller_id, message_offer) VALUES ('${SILLA}', '${PERSONAS["quien oferto"]}', 'Tengo una');
    -- El disparador de la zona, con una funcion que siempre rechaza: cerrar no debe despertarlo.
    CREATE FUNCTION public.exigir_cobertura_operacion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fuera de zona'; END $$;
    ${tramo(cobertura, "create trigger exigir_cobertura_purchase_requests", ";")}`);
  return db;
}

/** Corre algo como esa persona y lo deshace. Devuelve cuantas filas dio, o el codigo del rechazo. */
async function intentar(db: PGlite, quien: Quien, sql: string, antes = ""): Promise<number | string> {
  const rol = quien === "sin sesion" ? "anon" : quien === "servidor" ? "service_role" : "authenticated";
  await db.exec("BEGIN");
  try {
    if (antes) await db.exec(antes);
    await db.exec(`SET LOCAL ROLE ${rol};
      SELECT set_config('request.jwt.claim.sub', '${quien in PERSONAS ? PERSONAS[quien as Persona] : ""}', true)`);
    return (await db.query(sql)).rows.length;
  } catch (error) {
    return String((error as { code?: string }).code);
  } finally {
    await db.exec("ROLLBACK");
  }
}

/** Lo que manda la app: solo el estado, solo la propia y solo si sigue abierta. */
const cerrar = (persona: Persona, solicitud = SILLA) => `UPDATE public.purchase_requests SET status = 'closed'
  WHERE id = '${solicitud}' AND buyer_id = '${PERSONAS[persona]}' AND status = 'open' RETURNING id`;
const YA_CERRADA = `${cerrar("duena")};`;
const VER = `SELECT id FROM public.purchase_requests WHERE id = '${SILLA}'`;
const VER_OFERTAS = `SELECT id FROM public.request_responses WHERE request_id = '${SILLA}'`;
const OFERTAR = `INSERT INTO public.request_responses (request_id, seller_id, message_offer)
  VALUES ('${SILLA}', '${PERSONAS["otra persona"]}', 'Yo tengo otra') RETURNING id`;
const CAMBIAR_OFERTA = "UPDATE public.request_responses SET message_offer = 'Te la dejo en menos' RETURNING id";
const QUITAR_OFERTA = "DELETE FROM public.request_responses RETURNING id";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const db = await abrirBase();

  await check("la duena cierra la suya, y un segundo toque ya no encuentra nada que cambiar", async () => {
    assert.equal(await intentar(db, "duena", cerrar("duena")), 1);
    assert.equal(await intentar(db, "duena", cerrar("duena"), YA_CERRADA), 0);
    assert.equal(await intentar(db, "duena", `${VER} AND status = 'closed'`, YA_CERRADA), 1);
  });

  await check("una vencida no se cierra", async () => {
    assert.equal(await intentar(db, "duena", cerrar("duena", MESA)), 0);
  });

  await check("nadie mas la cierra, ni pidiendoselo directo a la base", async () => {
    const directo = `UPDATE public.purchase_requests SET status = 'closed' WHERE id = '${SILLA}' RETURNING id`;
    assert.equal(await intentar(db, "duena", directo), 1);
    assert.equal(await intentar(db, "quien oferto", directo), 0);
    assert.equal(await intentar(db, "otra persona", directo), 0);
    assert.equal(await intentar(db, "sin sesion", directo), "42501");
  });

  await check("una cuenta suspendida no cierra ni la suya", async () => {
    assert.equal(await intentar(db, "suspendida", cerrar("suspendida", CAMA)), "42501");
  });

  await check("cerrada, deja de recibir ofertas y las que tiene ya no cambian", async () => {
    for (const [quien, sql] of [["otra persona", OFERTAR], ["quien oferto", CAMBIAR_OFERTA]] as const) {
      assert.equal(await intentar(db, quien, sql), 1);
      assert.equal(await intentar(db, quien, sql, YA_CERRADA), "42501");
    }
  });

  await check("las ofertas recibidas se quedan: su duena las sigue viendo, y quien oferto puede quitar la suya", async () => {
    assert.equal(await intentar(db, "duena", VER_OFERTAS, YA_CERRADA), 1);
    assert.equal(await intentar(db, "quien oferto", QUITAR_OFERTA, YA_CERRADA), 1);
  });

  await check("deja de salir en Inicio, y solo su duena la sigue viendo", async () => {
    const cerca = "(19.04, -98.2)";
    for (const [quien, sql] of [
      ["otra persona", `SELECT id FROM public.feed_nearby_requests_v2${cerca}`],
      ["otra persona", `SELECT slug FROM public.nearby_request_categories${cerca}`],
      ["servidor", "SELECT id FROM public.home_guest_requests_preview()"],
      ["otra persona", VER],
      ["sin sesion", VER],
    ] as const) {
      assert.equal(await intentar(db, quien, sql), 1, `antes: ${quien}, ${sql}`);
      assert.equal(await intentar(db, quien, sql, YA_CERRADA), 0, `despues: ${quien}, ${sql}`);
    }
    assert.equal(await intentar(db, "duena", VER, YA_CERRADA), 1);
  });

  console.log(`${checks} comprobaciones de cerrar una solicitud`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
