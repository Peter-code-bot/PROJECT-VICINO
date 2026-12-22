import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { CATEGORIES } from "../packages/shared/src/constants/categories.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = read("supabase/migrations/20261224001000_ampliar_catalogo_categorias.sql");
const rollback = read("docs/rollback/20261224001000_ampliar_catalogo_categorias_rollback.sql");
const sql = (name) => read(`supabase/migrations/${name}.sql`);
const db = new PGlite();

try {
  // Los datos de catálogo y pagos provienen de las migraciones reales.
  // PGlite sólo necesita las tablas y permisos mínimos de estas migraciones.
  await db.exec(sql("20260320000003_categories").split("-- RLS")[0]);
  await db.exec(`CREATE TABLE products_services (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    categoria text NOT NULL,
    categoria_id uuid REFERENCES categories(id)
  );`);
  await db.exec(sql("20260411000001_expand_categories"));
  await db.exec(sql("20260411000005_proveedores_mayoreo"));
  await db.exec(sql("20260819000003_categoria_deportes_aventura"));
  await db.exec(sql("20260826160000_reconciliar_columnas_y_categorias_fuera_de_banda")
    .split("INSERT INTO public.categories")[1].split("-- VERIFY")[0].replace(/^/, "INSERT INTO public.categories"));
  await db.exec(sql("20260826253000_renombrar_postres_a_dulces"));
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated;");
  await db.exec(sql("20261014054500_comunidades_categorias_foto").split("ALTER TABLE public.communities ADD COLUMN")[0]);
  const payments = sql("20261217090000_pagos_base");
  await db.exec("CREATE TABLE public.pagos_categorias" + payments.split("CREATE TABLE public.pagos_categorias")[1].split("-- Cuenta de cobro")[0]);
  await db.exec("INSERT INTO public.pagos_categorias" + payments.split("INSERT INTO public.pagos_categorias")[1].split("INSERT INTO public.pagos_latido")[0]);
  await db.exec(`CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    CREATE TABLE communities (categoria_id text REFERENCES community_categories(id));
    INSERT INTO products_services (categoria, categoria_id)
      SELECT slug, id FROM categories WHERE slug IN ('servicios-hogar', 'libros', 'materiales-construccion');
    INSERT INTO communities VALUES ('otros');`);

  const rows = async (query) => (await db.query(query)).rows;
  const categories = await rows("SELECT slug, id, parent_id, orden FROM categories ORDER BY slug");
  const beforeNames = await rows("SELECT slug, nombre FROM categories ORDER BY slug");
  const beforePayments = await rows("SELECT * FROM pagos_categorias ORDER BY slug");
  const beforeProducts = await rows("SELECT * FROM products_services ORDER BY id");
  const beforeCommunityCategories = await rows("SELECT id, source_category_id FROM community_categories ORDER BY id");
  const counts = () => rows(`SELECT
    (SELECT count(*)::int FROM categories WHERE activo AND parent_id IS NULL) principales,
    (SELECT count(*)::int FROM categories WHERE activo AND parent_id IS NOT NULL) hijas,
    (SELECT count(*)::int FROM community_categories WHERE activo) comunidad`);
  assert.deepEqual(await counts(), [{ principales: 32, hijas: 10, comunidad: 33 }]);

  await db.exec(migration);
  assert.deepEqual(await counts(), [{ principales: 61, hijas: 10, comunidad: 62 }]);
  const allCategories = await rows("SELECT slug, id, parent_id, orden FROM categories ORDER BY slug");
  const oldSlugs = new Set(categories.map((c) => c.slug));
  assert.deepEqual(allCategories.filter((c) => oldSlugs.has(c.slug)), categories);
  const bySlug = (a, b) => a.slug.localeCompare(b.slug, "en");
  const catalogRows = await rows("SELECT slug, nombre, parent_id IS NOT NULL AS hidden, icono FROM categories WHERE activo");
  assert.equal(CATEGORIES.length, 71);
  assert.equal(CATEGORIES.filter((c) => !c.hidden_in_form).length, 61);
  assert.deepEqual(
    catalogRows.map(({ slug, nombre, hidden }) => ({ slug, nombre, hidden })).sort(bySlug),
    CATEGORIES.map((c) => ({ slug: c.slug, nombre: c.name, hidden: c.hidden_in_form })).sort(bySlug),
  );
  assert.deepEqual(
    catalogRows.filter((c) => !oldSlugs.has(c.slug)).map(({ slug, icono }) => ({ slug, icono })).sort(bySlug),
    CATEGORIES.filter((c) => !oldSlugs.has(c.slug)).map((c) => ({ slug: c.slug, icono: c.icon })).sort(bySlug),
  );
  assert.deepEqual(await rows("SELECT * FROM pagos_categorias ORDER BY slug"), beforePayments);
  assert.deepEqual(await rows("SELECT * FROM products_services ORDER BY id"), beforeProducts);
  const oldCommunityIds = new Set(beforeCommunityCategories.map((c) => c.id));
  const allCommunityCategories = await rows("SELECT id, source_category_id FROM community_categories ORDER BY id");
  assert.deepEqual(allCommunityCategories.filter((c) => oldCommunityIds.has(c.id)), beforeCommunityCategories);
  assert.deepEqual(await rows("SELECT nombre FROM community_categories WHERE id = 'otros'"), [{ nombre: "Otros" }]);
  assert.deepEqual(await rows("SELECT slug, nombre FROM categories WHERE slug IN ('libros', 'herramientas', 'diseno-tech', 'otros', 'materiales-construccion') ORDER BY slug"), [
    { slug: "diseno-tech", nombre: "Diseño y Tecnología" },
    { slug: "herramientas", nombre: "Ferretería y Herramientas" },
    { slug: "libros", nombre: "Libros" },
    { slug: "materiales-construccion", nombre: "Materiales de Construcción al Mayoreo" },
    { slug: "otros", nombre: "Otros Productos" },
  ]);

  await db.exec(`INSERT INTO products_services (categoria, categoria_id)
    SELECT slug, id FROM categories WHERE slug = 'servicios-profesionales';
    INSERT INTO communities VALUES ('servicios-profesionales');
    INSERT INTO supabase_migrations.schema_migrations VALUES ('20261224001000');`);
  const afterProducts = await rows("SELECT * FROM products_services ORDER BY id");
  const afterCommunities = await rows("SELECT * FROM communities ORDER BY categoria_id");
  await db.exec(rollback);
  assert.deepEqual(await counts(), [{ principales: 32, hijas: 10, comunidad: 33 }]);
  assert.deepEqual(await rows("SELECT * FROM products_services ORDER BY id"), afterProducts);
  assert.deepEqual(await rows("SELECT * FROM communities ORDER BY categoria_id"), afterCommunities);
  assert.deepEqual((await rows("SELECT slug, nombre FROM categories ORDER BY slug")).filter((c) => oldSlugs.has(c.slug)), beforeNames);
  assert.deepEqual(await rows("SELECT slug, id, parent_id, orden FROM categories ORDER BY slug"), allCategories);
  assert.deepEqual(await rows("SELECT * FROM pagos_categorias ORDER BY slug"), beforePayments);

  await db.exec(migration);
  assert.deepEqual(await counts(), [{ principales: 61, hijas: 10, comunidad: 62 }]);
  assert.deepEqual(await rows("SELECT slug, id, parent_id, orden FROM categories ORDER BY slug"), allCategories);
  await db.exec(migration);
  assert.deepEqual(await counts(), [{ principales: 61, hijas: 10, comunidad: 62 }]);
  await db.exec(rollback);
  await db.exec("INSERT INTO pagos_categorias (slug, permitida) VALUES ('abarrotes', true)");
  await assert.rejects(db.exec(migration), /Un slug nuevo tiene habilitado el pago protegido/);
  assert.deepEqual(await counts(), [{ principales: 32, hijas: 10, comunidad: 33 }]);
  console.log("Catálogo 32+10 → 61+10, comunidades 33 → 62, IDs y relaciones conservados, pagos intactos, rollback y reaplicación verificados en PGlite.");
} finally {
  await db.close();
}
