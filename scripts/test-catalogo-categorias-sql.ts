import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { CATEGORIES } from "../packages/shared/src/constants/categories";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

async function main() {
  const cuatroServicios = read("supabase/migrations/20261228000100_cuatro_categorias_de_servicio.sql");
  const migration = read("supabase/migrations/20261230001000_ampliar_catalogo_categorias.sql");
  const rollback = read("docs/rollback/20261230001000_ampliar_catalogo_categorias_rollback.sql");
  const sql = (name: string) => read(`supabase/migrations/${name}.sql`);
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
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated;
      ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Anyone can view active categories" ON public.categories FOR SELECT USING (activo = TRUE);
      GRANT SELECT ON public.categories TO anon, authenticated;`);
    await db.exec(sql("20261014054500_comunidades_categorias_foto").split("ALTER TABLE public.communities ADD COLUMN")[0]);
    await db.exec(cuatroServicios);
    const payments = sql("20261217090000_pagos_base");
    await db.exec("CREATE TABLE public.pagos_categorias" + payments.split("CREATE TABLE public.pagos_categorias")[1].split("-- Cuenta de cobro")[0]);
    await db.exec("INSERT INTO public.pagos_categorias" + payments.split("INSERT INTO public.pagos_categorias")[1].split("INSERT INTO public.pagos_latido")[0]);
    await db.exec(`CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
      CREATE TABLE communities (categoria_id text REFERENCES community_categories(id));
      INSERT INTO products_services (categoria, categoria_id)
        SELECT slug, id FROM categories WHERE slug IN ('servicios-hogar', 'libros', 'materiales-construccion', 'servicios-belleza', 'profesionistas');
      INSERT INTO communities VALUES ('otros'), ('servicios-automotriz');`);

    const rows = async <T = Record<string, unknown>>(query: string) => (await db.query<T>(query)).rows;
    const categories = await rows<{ slug: string; id: string; parent_id: string | null; orden: number }>("SELECT slug, id, parent_id, orden FROM categories ORDER BY slug");
    const beforeNames = await rows("SELECT slug, nombre FROM categories ORDER BY slug");
    const beforePayments = await rows("SELECT * FROM pagos_categorias ORDER BY slug");
    const beforeProducts = await rows("SELECT * FROM products_services ORDER BY id");
    const beforeCommunityCategories = await rows<{ id: string; source_category_id: string | null }>("SELECT id, source_category_id FROM community_categories ORDER BY id");
    const counts = () => rows(`SELECT
      (SELECT count(*)::int FROM categories WHERE activo AND parent_id IS NULL) principales,
      (SELECT count(*)::int FROM categories WHERE activo AND parent_id IS NOT NULL) hijas,
      (SELECT count(*)::int FROM community_categories WHERE activo) comunidad`);
    const visibleAsRole = async (role: string) => {
      await db.exec(`SET ROLE ${role};`);
      try {
        return (await rows(`SELECT
          (SELECT count(*)::int FROM categories WHERE parent_id IS NULL) principales,
          (SELECT count(*)::int FROM categories WHERE parent_id IS NOT NULL) hijas,
          (SELECT count(*)::int FROM community_categories) comunidad`))[0];
      } finally {
        await db.exec("RESET ROLE;");
      }
    };
    assert.deepEqual(await counts(), [{ principales: 36, hijas: 10, comunidad: 37 }]);

    await db.exec(migration);
    assert.deepEqual(await counts(), [{ principales: 61, hijas: 10, comunidad: 62 }]);
    const allCategories = await rows<{ slug: string; id: string; parent_id: string | null; orden: number }>("SELECT slug, id, parent_id, orden FROM categories ORDER BY slug");
    const oldSlugs = new Set(categories.map((c) => c.slug));
    assert.deepEqual(allCategories.filter((c) => oldSlugs.has(c.slug)), categories);
    const bySlug = (a: { slug: string }, b: { slug: string }) => a.slug.localeCompare(b.slug, "en");
    const catalogRows = await rows<{ slug: string; nombre: string; hidden: boolean; icono: string }>("SELECT slug, nombre, parent_id IS NOT NULL AS hidden, icono FROM categories WHERE activo");
    assert.equal(CATEGORIES.length, 71);
    assert.equal(CATEGORIES.filter((c) => !c.hidden_in_form).length, 60);
    assert.deepEqual(
      catalogRows.map(({ slug, nombre }) => ({ slug, nombre })).sort(bySlug),
      CATEGORIES.map((c) => ({ slug: c.slug, nombre: c.name })).sort(bySlug),
    );
    assert.equal(
      catalogRows.filter((c) => c.hidden).every((c) => CATEGORIES.find((cat) => cat.slug === c.slug)?.hidden_in_form === true),
      true,
    );
    assert.deepEqual(
      CATEGORIES.filter((c) => !oldSlugs.has(c.slug) && c.hidden_in_form).map((c) => c.slug),
      ["cuidado-personas"],
    );
    assert.equal(
      CATEGORIES.filter((c) => !oldSlugs.has(c.slug) && c.slug !== "cuidado-personas").every((c) => c.hidden_in_form === false),
      true,
    );
    assert.deepEqual(
      catalogRows.filter((c) => !oldSlugs.has(c.slug)).map(({ slug, icono }) => ({ slug, icono })).sort(bySlug),
      CATEGORIES.filter((c) => !oldSlugs.has(c.slug)).map((c) => ({ slug: c.slug, icono: c.icon })).sort(bySlug),
    );
    assert.deepEqual(await rows("SELECT * FROM pagos_categorias ORDER BY slug"), beforePayments);
    assert.deepEqual(await rows("SELECT * FROM products_services ORDER BY id"), beforeProducts);
    const oldCommunityIds = new Set(beforeCommunityCategories.map((c) => c.id));
    const allCommunityCategories = await rows<{ id: string; source_category_id: string | null }>("SELECT id, source_category_id FROM community_categories ORDER BY id");
    assert.deepEqual(allCommunityCategories.filter((c) => oldCommunityIds.has(c.id)), beforeCommunityCategories);
    assert.deepEqual(await rows("SELECT nombre FROM community_categories WHERE id = 'otros'"), [{ nombre: "Otros" }]);
    assert.deepEqual(await rows("SELECT slug, nombre, icono, orden FROM categories WHERE slug IN ('servicios-belleza', 'servicios-automotriz', 'servicios-mascotas', 'profesionistas') ORDER BY orden"), [
      { slug: "servicios-belleza", nombre: "Belleza y Cuidado Personal", icono: "Scissors", orden: 33 },
      { slug: "servicios-automotriz", nombre: "Servicio Automotriz", icono: "CarFront", orden: 34 },
      { slug: "servicios-mascotas", nombre: "Servicios para Mascotas", icono: "Dog", orden: 35 },
      { slug: "profesionistas", nombre: "Profesionistas", icono: "Scale", orden: 36 },
    ]);
    assert.deepEqual(await rows("SELECT slug, nombre FROM categories WHERE slug IN ('libros', 'herramientas', 'diseno-tech', 'otros', 'materiales-construccion') ORDER BY slug"), [
      { slug: "diseno-tech", nombre: "Diseño y Tecnología" },
      { slug: "herramientas", nombre: "Ferretería y Herramientas" },
      { slug: "libros", nombre: "Libros" },
      { slug: "materiales-construccion", nombre: "Materiales de Construcción al Mayoreo" },
      { slug: "otros", nombre: "Otros Productos" },
    ]);
    for (const role of ["anon", "authenticated"]) {
      assert.deepEqual(await visibleAsRole(role), { principales: 61, hijas: 10, comunidad: 62 }, role);
      await db.exec(`SET ROLE ${role};`);
      try {
        await assert.rejects(db.exec("INSERT INTO public.community_categories (id, nombre) VALUES ('otra', 'Otra')"), /permission denied/);
        await assert.rejects(db.exec("INSERT INTO public.categories (slug, nombre, icono) VALUES ('otra', 'Otra', 'Tag')"), /permission denied|row-level security/);
      } finally {
        await db.exec("RESET ROLE;");
      }
    }

    await db.exec(`INSERT INTO products_services (categoria, categoria_id)
      SELECT slug, id FROM categories WHERE slug = 'flores';
      INSERT INTO communities VALUES ('flores');
      INSERT INTO supabase_migrations.schema_migrations VALUES ('20261230001000');`);
    const afterProducts = await rows("SELECT * FROM products_services ORDER BY id");
    const afterCommunities = await rows("SELECT * FROM communities ORDER BY categoria_id");
    await db.exec(rollback);
    assert.deepEqual(await counts(), [{ principales: 36, hijas: 10, comunidad: 37 }]);
    assert.deepEqual(await visibleAsRole("anon"), { principales: 36, hijas: 10, comunidad: 37 });
    assert.deepEqual(await visibleAsRole("authenticated"), { principales: 36, hijas: 10, comunidad: 37 });
    assert.deepEqual(await rows("SELECT * FROM products_services ORDER BY id"), afterProducts);
    assert.deepEqual(await rows("SELECT * FROM communities ORDER BY categoria_id"), afterCommunities);
    assert.deepEqual((await rows<{ slug: string; nombre: string }>("SELECT slug, nombre FROM categories ORDER BY slug")).filter((c) => oldSlugs.has(c.slug)), beforeNames);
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
    assert.deepEqual(await counts(), [{ principales: 36, hijas: 10, comunidad: 37 }]);
    await db.exec("DELETE FROM pagos_categorias WHERE slug = 'abarrotes'");
    // Tras el rollback, la fila 'flores' sigue existiendo (inactiva) para preservar su UUID.
    await db.exec("UPDATE categories SET nombre = 'Otra' WHERE slug = 'flores'");
    await assert.rejects(db.exec(migration), /FRENO: ya existe otra categoría incompatible.*flores/);
    assert.deepEqual((await rows("SELECT nombre FROM categories WHERE slug = 'flores'"))[0], { nombre: "Otra" });
    await db.exec("UPDATE categories SET nombre = 'Flores' WHERE slug = 'flores'");
    await db.exec("UPDATE community_categories SET nombre = 'Otra Comunidad' WHERE id = 'flores'");
    await assert.rejects(db.exec(migration), /FRENO: ya existe otra categoría de comunidad incompatible.*flores/);
    assert.deepEqual((await rows("SELECT nombre FROM community_categories WHERE id = 'flores'"))[0], { nombre: "Otra Comunidad" });
    console.log("Catálogo 36+10 → 61+10, comunidades 37 → 62, IDs y relaciones conservados, roles anon/authenticated, pagos intactos, rollback, frenos y reaplicación verificados en PGlite.");
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
