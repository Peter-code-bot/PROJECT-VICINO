// PostgreSQL en WASM: prueba 20261230005000_buscar_por_sinonimos_y_errores.sql sobre
// 20261229000100 y 20261229000900, incluyendo sinónimos/modismos mexicanos, ranking en 4 niveles,
// tolerancia acotada a 1 error de tecleo, cero falsos positivos, privacidad/bloqueos, permisos,
// rendimiento con 300+ filas, paridad de contrato con @vicino/shared, idempotencia, freno y rollback.
//   pnpm exec tsx scripts/test-buscar-sinonimos-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { buscarCategorias } from "../packages/shared/src/constants/categories";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const migracion = (nombre: string) => leer(`supabase/migrations/${nombre}.sql`);
const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no está en la migración: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

const POR_PAGINAS = "20261229000100_buscar_por_paginas";
const POR_PALABRAS = "20261229000900_buscar_por_palabras";
const POR_SINONIMOS = "20261230005000_buscar_por_sinonimos_y_errores";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, TIENDA, ANA] = [1, 2, 3].map(id) as [string, string, string];
const pub = (n: number) => id(1000 + n);
const numero = (uuid: string) => Number(uuid.slice(-12)) - 1000;
const CENTRO = { p_lat: 19.04, p_lng: -98.2 };
const ORDENES = ["nearest", "newest", "price_asc", "price_desc", "most_sold"] as const;

type Argumentos = Record<string, unknown>;
interface Pagina { total: number; ids: string[] }
let db: PGlite;

const como = <T>(persona: string | null, hacer: (tx: Transaction) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${persona ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', true);`);
    return hacer(tx);
  }) as Promise<T>;

const TIPOS: Record<string, string> = {
  p_texto: "text", p_categoria: "text", p_tipo: "text", p_precio_min: "numeric", p_precio_max: "numeric", p_solo_de: "uuid[]",
  p_lat: "double precision", p_lng: "double precision", p_radio: "integer", p_orden: "text", p_desde: "integer", p_cuantas: "integer",
};

const buscar = (argumentos: Argumentos = {}, persona: string | null = null): Promise<Pagina> => como(persona, async (tx) => {
  const nombres = Object.keys(argumentos);
  const { rows } = await tx.query<Pagina>(nombres.length === 0 ? "SELECT * FROM public.buscar_publicaciones()" : `
    SELECT b.* FROM json_to_record($1::json) AS a(${nombres.map((n) => `${n} ${TIPOS[n]}`).join(", ")}),
      public.buscar_publicaciones(${nombres.map((n) => `${n} => a.${n}`).join(", ")}) AS b`,
  nombres.length === 0 ? [] : [JSON.stringify(argumentos)]);
  return rows[0]!;
});
const numeros = async (argumentos?: Argumentos, persona?: string | null) => (await buscar(argumentos, persona)).ids.map(numero);

const aplicar = async (nombre: string) => db.exec(`BEGIN; ${await migracion(nombre)}
  INSERT INTO supabase_migrations.schema_migrations VALUES ('${nombre.slice(0, 14)}') ON CONFLICT DO NOTHING; COMMIT;`);
const revertir = async (nombre: string) => db.exec(`BEGIN; ${await leer(`docs/rollback/${nombre}_rollback.sql`)} COMMIT;`);

async function publicar(
  n: number,
  p: {
    de?: string; titulo: string; descripcion?: string | null; precio?: number | null; tipo?: string;
    ventas?: number | null; dias?: number; km?: number; estatus?: string; oculta?: boolean;
    categorias?: [slug: string, principal: boolean][];
  },
) {
  const {
    de = VENDE, titulo, descripcion = null, precio = 100, tipo = "producto", ventas = 0, dias = 0,
    km = 0, estatus = "disponible", oculta = false, categorias = [["comida", true]],
  } = p;
  await db.query(
    `INSERT INTO public.products_services (id, creador_id, titulo, descripcion, precio, tipo, ventas_count, created_at, ubicacion_geo, estatus, is_hidden)
     VALUES ($1, $2, $3, $4, $5, $6, $7, timestamptz '2026-12-20 12:00+00' - $8::integer * interval '1 day',
             point(${CENTRO.p_lng}, ${CENTRO.p_lat} + $9::float8 / 111.0), $10, $11)`,
    [pub(n), de, titulo, descripcion, precio, tipo, ventas, dias, km, estatus, oculta],
  );
  for (const [slug, principal] of categorias) {
    await db.query(
      "INSERT INTO public.product_categories (product_id, categoria_id, is_primary) SELECT $1, c.id, $3 FROM public.categories c WHERE c.slug = $2",
      [pub(n), slug, principal],
    );
  }
}

before(async () => {
  db = new PGlite();
  const enums = await migracion("20260320000001_extensions_enums");
  await db.exec(`
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE SCHEMA vicino_guard; GRANT USAGE ON SCHEMA vicino_guard TO anon, authenticated;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    ${["app_role", "listing_status", "listing_type"].map((tipo) => tramo(enums, `CREATE TYPE ${tipo} AS ENUM`, ";")).join("\n")}

    CREATE DOMAIN public.geometry AS point; CREATE DOMAIN public.geography AS point;
    CREATE FUNCTION public.ST_X(public.geometry) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT ($1::point)[0] $$;
    CREATE FUNCTION public.ST_Y(public.geometry) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT ($1::point)[1] $$;
    CREATE FUNCTION public.ST_MakePoint(float8, float8) RETURNS public.geometry IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT point($1, $2)::public.geometry $$;
    CREATE FUNCTION public.ST_SetSRID(public.geometry, integer) RETURNS public.geometry IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION public.ST_Distance(public.geography, public.geography) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS
      $$ SELECT sqrt(power((($1::point)[0] - ($2::point)[0]) * 105000, 2) + power((($1::point)[1] - ($2::point)[1]) * 111000, 2)) $$;
    CREATE FUNCTION public.ST_DWithin(public.geography, public.geography, float8) RETURNS boolean IMMUTABLE STRICT LANGUAGE sql AS
      $$ SELECT public.ST_Distance($1, $2) <= $3 $$;

    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.user_blocks (blocker_id uuid NOT NULL, blocked_id uuid NOT NULL);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text NOT NULL, es_vendedor boolean DEFAULT true, seller_type text DEFAULT 'casual',
      nombre_negocio text, trust_level text DEFAULT 'nuevo', average_rating numeric, reviews_count integer, is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text NOT NULL UNIQUE, nombre text, activo boolean DEFAULT true);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
      titulo text NOT NULL, descripcion text, precio numeric(10, 2), precio_negociable boolean DEFAULT false, modo_precio text DEFAULT 'fijo',
      tipo public.listing_type NOT NULL DEFAULT 'producto', tipo_entrega text, categoria text, slug text, imagen_principal text,
      ventas_count integer DEFAULT 0, created_at timestamptz DEFAULT now(), ubicacion_geo public.geography,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.product_categories (product_id uuid NOT NULL REFERENCES public.products_services ON DELETE CASCADE,
      categoria_id uuid NOT NULL REFERENCES public.categories, is_primary boolean NOT NULL DEFAULT false, PRIMARY KEY (product_id, categoria_id));
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.profiles TO anon, authenticated;
    GRANT SELECT (id, creador_id, titulo, precio, estatus, is_hidden) ON public.products_services TO anon, authenticated;
    CREATE POLICY "block_aware_profiles_select" ON public.profiles FOR SELECT USING (false);
    CREATE POLICY "block_aware_products_select" ON public.products_services FOR SELECT USING (false);`);

  await db.exec(tramo(await migracion("20260320000002_profiles"), "CREATE OR REPLACE FUNCTION has_role(", "SECURITY DEFINER;"));
  await db.exec(tramo(await migracion("20260930220000_mapa_publicaciones_aproximadas"), "ALTER TABLE public.products_services ADD COLUMN ubicacion_mapa", "STORED;"));
  const nombres = await migracion("20261003213000_identidad_publica_modo_tienda");
  await db.exec(nombres.slice(0, nombres.indexOf("DO $migration$")));
  const bloqueos = await migracion("20260912100000_bloqueo_bidireccional_desde_helper");
  await db.exec(tramo(bloqueos, "create or replace function vicino_guard.bloqueados_conmigo()", "$function$;"));
  await db.exec(tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );"));
  await db.exec(tramo(await migracion("20260913130000_catalogo_coordenada_exacta_y_vendedor_suspendido"), 'ALTER POLICY "block_aware_products_select"', "\n  );"));
  await db.exec(tramo(await migracion("20261206230000_cerca_de_ti_sobre_el_punto_publico"), "CREATE OR REPLACE FUNCTION public.search_nearby_products_v4(", "$function$;"));
  await db.exec(`
    INSERT INTO public.categories (slug, nombre, activo) VALUES
      ('comida', 'Comida y Bebidas', true),
      ('flores', 'Flores', true),
      ('eventos', 'Eventos', true),
      ('servicios-belleza', 'Belleza y Cuidado Personal', true),
      ('inmuebles', 'Inmuebles', true),
      ('calzado', 'Calzado', true),
      ('empleos', 'Empleos', true),
      ('instrumentos-musicales', 'Instrumentos Musicales', true),
      ('apagada', 'Apagada', false);
  `);
  await aplicar(POR_PAGINAS);
  await aplicar(POR_PALABRAS);
  await aplicar(POR_SINONIMOS);
});

after(() => db.close());

beforeEach(() => db.exec(`
  DELETE FROM public.user_blocks; DELETE FROM public.products_services; DELETE FROM public.profiles;
  INSERT INTO public.profiles (id, nombre, seller_type, nombre_negocio) VALUES
    ('${VENDE}', 'Vende', 'casual', NULL),
    ('${TIENDA}', 'María Pérez', 'business', 'Jardín Āndrea'),
    ('${ANA}', 'Ana', 'casual', NULL);`));

test("sinónimos y modismos mexicanos encuentran publicaciones por su categoría activa", async () => {
  await publicar(1, { titulo: "Arreglo de rosas", categorias: [["flores", true]] });
  await publicar(2, { titulo: "Noche Neón", tipo: "servicio", categorias: [["eventos", true]] });
  await publicar(3, { titulo: "Fade clásico", tipo: "servicio", categorias: [["servicios-belleza", true]] });
  await publicar(4, { titulo: "Estudio amueblado", tipo: "servicio", categorias: [["inmuebles", true]] });
  await publicar(5, { titulo: "Air Force 1", categorias: [["calzado", true]] });
  await publicar(6, { titulo: "Vacante medio tiempo", categorias: [["empleos", true]] });
  await publicar(7, { titulo: "Oculta floral", categorias: [["apagada", true]] });

  assert.deepEqual(await numeros({ p_texto: "florería" }), [1]);
  assert.deepEqual(await numeros({ p_texto: "ramos" }), [1]);
  assert.deepEqual(await numeros({ p_texto: "flors" }), [1]);
  assert.deepEqual(await numeros({ p_texto: "antro" }), [2]);
  assert.deepEqual(await numeros({ p_texto: "pedas" }), [2]);
  assert.deepEqual(await numeros({ p_texto: "fiesta" }), [2]);
  assert.deepEqual(await numeros({ p_texto: "barbero" }), [3]);
  assert.deepEqual(await numeros({ p_texto: "depa" }), [4]);
  assert.deepEqual(await numeros({ p_texto: "tenis" }), [5]);
  assert.deepEqual(await numeros({ p_texto: "chamba" }), [6]);
  assert.deepEqual(await numeros({ p_texto: "apagada" }), []);

  // Paridad con @vicino/shared
  assert.equal(buscarCategorias("florería")[0]?.slug, "flores");
  assert.equal(buscarCategorias("ramos")[0]?.slug, "flores");
  assert.equal(buscarCategorias("antro")[0]?.slug, "eventos");
  assert.equal(buscarCategorias("pedas")[0]?.slug, "eventos");
});

test("ranking estricto de 4 niveles en todos los órdenes", async () => {
  // Consulta "ramos": literal en título (4) > sinónimo de categoría flores (1).
  await publicar(1, { titulo: "Rosas rojas", dias: 0, precio: 10, km: 0, ventas: 99, categorias: [["flores", true]] });
  await publicar(2, { titulo: "Ramos grandes", dias: 9, precio: 500, km: 9, ventas: 0, categorias: [["comida", true]] });
  for (const p_orden of ORDENES) {
    assert.deepEqual(await numeros({ p_texto: "ramos", p_orden, ...CENTRO }), [2, 1], p_orden);
  }

  // Consulta "zapatos":
  //   4: literal en título ("Zapatos de piel", en comida)
  //   3: raíz/fonética en título ("Sapato urbano", en comida)
  //   2: error de tecleo acotado en título ("Zaptos cómodos", en comida)
  //   1: sinónimo de categoría calzado ("Tenis blancos", en calzado)
  await db.exec("DELETE FROM public.products_services;");
  await publicar(1, { titulo: "Tenis blancos", dias: 0, precio: 10, km: 0, ventas: 99, categorias: [["calzado", true]] });
  await publicar(2, { titulo: "Zaptos cómodos", dias: 2, precio: 50, km: 2, ventas: 50, categorias: [["comida", true]] });
  await publicar(3, { titulo: "Sapato urbano", dias: 5, precio: 200, km: 5, ventas: 10, categorias: [["comida", true]] });
  await publicar(4, { titulo: "Zapatos de piel", dias: 9, precio: 900, km: 9, ventas: 0, categorias: [["comida", true]] });
  for (const p_orden of ORDENES) {
    assert.deepEqual(await numeros({ p_texto: "zapatos", p_orden, ...CENTRO }), [4, 3, 2, 1], p_orden);
  }
});

test("errores de tecleo acotados y cero falsos positivos / privacidad", async () => {
  await publicar(1, { titulo: "Guitarra acústica", categorias: [["instrumentos-musicales", true]] });
  await publicar(2, { titulo: "Zapatos de piel", categorias: [["calzado", true]] });
  await publicar(3, { titulo: "Flores naturales", categorias: [["flores", true]] });
  await publicar(4, { titulo: "Hamburguesa doble", categorias: [["comida", true]] });
  await publicar(5, { titulo: "Pan con gluten", categorias: [["comida", true]] });
  await publicar(6, { titulo: "Pan sin gluten", categorias: [["comida", true]] });
  await publicar(7, { titulo: "Taza de barro", categorias: [["comida", true]] });
  await publicar(8, { de: TIENDA, titulo: "Maceta", categorias: [["comida", true]] });

  assert.deepEqual(await numeros({ p_texto: "guitara" }), [1]);
  assert.deepEqual(await numeros({ p_texto: "zaptos" }), [2]);
  assert.deepEqual(await numeros({ p_texto: "flroes" }), [3]);
  assert.deepEqual(await numeros({ p_texto: "hamburgesa" }), [4]);
  assert.deepEqual(await numeros({ p_texto: "pan sin gluten" }), [6]);
  assert.deepEqual(await numeros({ p_texto: "taza pastor" }), []);
  assert.deepEqual(await numeros({ p_texto: "zzzz" }), []);
  assert.deepEqual(await numeros({ p_texto: "María" }), []);
});

test("bloqueos, ocultas, pausadas, filtros y permisos se mantienen intactos", async () => {
  await publicar(1, { de: TIENDA, titulo: "Arreglo", tipo: "producto", precio: 200, categorias: [["flores", true]] });
  await publicar(2, { de: VENDE, titulo: "Arreglo pausado", estatus: "pausado", categorias: [["flores", true]] });
  await publicar(3, { de: VENDE, titulo: "Arreglo oculto", oculta: true, categorias: [["flores", true]] });
  await db.exec(`INSERT INTO public.user_blocks VALUES ('${TIENDA}', '${ANA}');`);

  assert.deepEqual(await numeros({ p_texto: "florería" }, ANA), []);
  assert.deepEqual(await numeros({ p_texto: "florería" }, VENDE), [1]);
  assert.deepEqual(await numeros({ p_texto: "florería", p_tipo: "servicio" }, VENDE), []);
  assert.deepEqual(await numeros({ p_texto: "florería", p_precio_min: 250 }, VENDE), []);
  assert.deepEqual(await numeros({ p_texto: "florería", p_categoria: "eventos" }, VENDE), []);

  const { rows: abiertas } = await db.query(`
    SELECT count(*)::integer AS n FROM pg_proc p
     WHERE p.pronamespace = 'vicino_guard'::regnamespace
       AND p.proname LIKE 'buscar\\_%'
       AND (has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  `);
  assert.deepEqual(abiertas, [{ n: 0 }]);
});

test("rendimiento acotado con 320 publicaciones", async () => {
  await db.exec(`
    INSERT INTO public.products_services (id, creador_id, titulo, descripcion, precio, created_at, ubicacion_geo)
    SELECT ('00000000-0000-4000-8000-' || lpad((2000 + n)::text, 12, '0'))::uuid,
           '${VENDE}', 'Artículo ' || n, 'Descripción de prueba ' || repeat('texto ', 30),
           100 + n, '2026-12-20 12:00+00', point(${CENTRO.p_lng}, ${CENTRO.p_lat})
      FROM generate_series(1, 320) n;
    INSERT INTO public.product_categories (product_id, categoria_id, is_primary)
    SELECT p.id, c.id, true FROM public.products_services p JOIN public.categories c ON c.slug = 'flores';
  `);
  const inicio = performance.now();
  const res = await buscar({ p_texto: "floreria", p_cuantas: 20, p_desde: 0 });
  assert.equal(res.total, 320);
  assert.equal(res.ids.length, 20);
  assert.ok(performance.now() - inicio < 10_000, "tardó demasiado");
});

test("idempotencia, rollback exacto y reaplicación", async () => {
  const { rows: md5Antes } = await db.query<{ m: string }>(
    "SELECT md5(replace(prosrc, chr(13), '')) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'buscar_publicaciones'",
  );
  await aplicar(POR_SINONIMOS);
  const { rows: md5Despues } = await db.query<{ m: string }>(
    "SELECT md5(replace(prosrc, chr(13), '')) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'buscar_publicaciones'",
  );
  assert.equal(md5Despues[0]?.m, md5Antes[0]?.m);

  await revertir(POR_SINONIMOS);
  const { rows: md5Rev } = await db.query<{ m: string }>(
    "SELECT md5(replace(prosrc, chr(13), '')) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'buscar_publicaciones'",
  );
  assert.equal(md5Rev[0]?.m, "6230324102528469f058b2e0b50b2ec5");
  await aplicar(POR_SINONIMOS);
});
