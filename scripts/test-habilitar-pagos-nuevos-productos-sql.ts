/** Contrato SQL de 20261230004000_habilitar_pagos_nuevos_productos.sql en PGlite.
 * Verifica los 10 productos habilitados (abarrotes y flores con clase_plazo='comida'),
 * los 2 productos denegados (bicicletas-movilidad y coleccionables), la ausencia de
 * los 13 servicios nuevos, el comportamiento real de pagos_puede_ofrecer y
 * crear_orden_protegida, privilegios, frenos, idempotencia y rollback pareado.
 * Comando: pnpm exec tsx scripts/test-habilitar-pagos-nuevos-productos-sql.ts */
import assert from "node:assert/strict";
import {
  A, B, asActor, cuentaPiloto, db, migracionesPagos, migration, montarBase, nuevaVenta,
  reversa, scalar, test,
} from "./pagos-sql/base";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261230004000_habilitar_pagos_nuevos_productos.sql";
const ROLLBACK = "20261230004000_habilitar_pagos_nuevos_productos_rollback.sql";

const NUEVOS_PRODUCTOS = [
  "abarrotes", "flores", "calzado", "papeleria", "productos-limpieza",
  "empaques-desechables", "autopartes-accesorios", "instrumentos-musicales",
  "videojuegos-consolas", "materiales-construccion-menudeo",
  "bicicletas-movilidad", "coleccionables",
] as const;

const SERVICIOS_NUEVOS = [
  "servicios-eventos", "reparacion-tecnologia", "construccion-remodelacion",
  "impresion-rotulacion", "lavanderia-tintoreria", "turismo-hospedaje",
  "paqueteria-mensajeria", "servicios-limpieza", "jardineria-paisajismo",
  "marketing-publicidad", "cuidado-personas", "costura-confeccion",
  "otros-servicios",
] as const;

const prodId = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS public.categories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug text NOT NULL UNIQUE,
      nombre text NOT NULL,
      parent_id uuid REFERENCES public.categories(id),
      activo boolean NOT NULL DEFAULT true
    );
  `);

  for (const slug of NUEVOS_PRODUCTOS) {
    await db.query("INSERT INTO public.categories (slug, nombre) VALUES ($1, $1)", [slug]);
  }
  for (const slug of SERVICIOS_NUEVOS) {
    await db.query("INSERT INTO public.categories (slug, nombre) VALUES ($1, $1)", [slug]);
  }

  const sqlMig = await migration(MIGRACION);
  const sqlRev = await reversa(ROLLBACK);

  await test("estado previo: 30 filas, 29 permitidas, 3 comida", async () => {
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias"), 30);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias WHERE permitida"), 29);
    assert.deepEqual(
      (await db.query("SELECT slug FROM public.pagos_categorias WHERE clase_plazo = 'comida' ORDER BY 1"))
        .rows.map((r: { slug: string }) => r.slug),
      ["alimentos-mayoreo", "comida", "postres"],
    );
  });

  await test("aplicar 20261230004000 deja 42/39/3/5 y 0 servicios nuevos", async () => {
    await db.exec(`BEGIN; ${sqlMig} INSERT INTO supabase_migrations.schema_migrations VALUES ('20261230004000'); COMMIT;`);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias"), 42);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias WHERE permitida"), 39);
    assert.deepEqual(
      (await db.query("SELECT slug FROM public.pagos_categorias WHERE NOT permitida ORDER BY 1"))
        .rows.map((r: { slug: string }) => r.slug),
      ["bicicletas-movilidad", "coleccionables", "vehiculos"],
    );
    assert.deepEqual(
      (await db.query("SELECT slug FROM public.pagos_categorias WHERE clase_plazo = 'comida' ORDER BY 1"))
        .rows.map((r: { slug: string }) => r.slug),
      ["abarrotes", "alimentos-mayoreo", "comida", "flores", "postres"],
    );
    assert.equal(
      await scalar("SELECT count(*)::int FROM public.pagos_categorias WHERE slug = ANY($1::text[])", [SERVICIOS_NUEVOS]),
      0,
    );
  });

  await test("pagos_puede_ofrecer y crear_orden_protegida respetan los 12 nuevos productos y servicios", async () => {
    const pFlores = prodId(1);
    const pCalzado = prodId(2);
    const pBici = prodId(3);
    const pColec = prodId(4);
    const pReparacion = prodId(5);
    await db.query(`INSERT INTO public.products_services (id, creador_id, titulo, tipo, categoria, precio, estatus, is_hidden) VALUES
      ($1, $6, 'Ramo de rosas', 'producto', 'flores', 250, 'disponible', false),
      ($2, $6, 'Tenis urbanos', 'producto', 'calzado', 400, 'disponible', false),
      ($3, $6, 'Bicicleta rodada 26', 'producto', 'bicicletas-movilidad', 1200, 'disponible', false),
      ($4, $6, 'Moneda antigua', 'producto', 'coleccionables', 600, 'disponible', false),
      ($5, $6, 'Cambio de pantalla', 'servicio', 'reparacion-tecnologia', 500, 'disponible', false)`,
    [pFlores, pCalzado, pBici, pColec, pReparacion, B]);

    const vFlores = await nuevaVenta({ producto: pFlores, precio: 250 });
    const vCalzado = await nuevaVenta({ producto: pCalzado, precio: 400 });
    const vBici = await nuevaVenta({ producto: pBici, precio: 1200 });
    const vColec = await nuevaVenta({ producto: pColec, precio: 600 });
    const vRep = await nuevaVenta({ producto: pReparacion, precio: 500 });

    assert.equal(await asActor(A, "SELECT public.pagos_puede_ofrecer($1)", [vFlores]), true);
    assert.equal(await asActor(A, "SELECT public.pagos_puede_ofrecer($1)", [vCalzado]), true);
    assert.equal(await asActor(A, "SELECT public.pagos_puede_ofrecer($1)", [vBici]), false);
    assert.equal(await asActor(A, "SELECT public.pagos_puede_ofrecer($1)", [vColec]), false);
    assert.equal(await asActor(A, "SELECT public.pagos_puede_ofrecer($1)", [vRep]), false);

    const ordenFlores = (await asActor(A, "SELECT public.crear_orden_protegida($1)", [vFlores])) as { orden_id: string };
    const ordenCalzado = (await asActor(A, "SELECT public.crear_orden_protegida($1)", [vCalzado])) as { orden_id: string };
    assert.equal(await scalar("SELECT clase_plazo FROM public.ordenes_pago WHERE id = $1", [ordenFlores.orden_id]), "comida");
    assert.equal(await scalar("SELECT clase_plazo FROM public.ordenes_pago WHERE id = $1", [ordenCalzado.orden_id]), "general");

    await assert.rejects(
      () => asActor(A, "SELECT public.crear_orden_protegida($1)", [vBici]),
      (e: { hint?: string }) => e.hint === "categoria_no_permitida",
    );
    await assert.rejects(
      () => asActor(A, "SELECT public.crear_orden_protegida($1)", [vColec]),
      (e: { hint?: string }) => e.hint === "categoria_no_permitida",
    );
    await assert.rejects(
      () => asActor(A, "SELECT public.crear_orden_protegida($1)", [vRep]),
      (e: { hint?: string }) => e.hint === "categoria_no_permitida",
    );
  });

  await test("idempotente, rollback vuelve a 30/29 exactos, reaplica y frena conflictos", async () => {
    await db.exec(`BEGIN; ${sqlMig} COMMIT;`);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias"), 42);

    await db.exec(`BEGIN; ${sqlRev} COMMIT;`);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias"), 30);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias WHERE permitida"), 29);
    assert.equal(await scalar("SELECT count(*)::int FROM supabase_migrations.schema_migrations WHERE version = '20261230004000'"), 0);

    // Freno ante conflicto manual preexistente
    await db.exec("INSERT INTO public.pagos_categorias (slug, permitida, clase_plazo) VALUES ('flores', true, 'general')");
    await assert.rejects(() => db.exec(`BEGIN; ${sqlMig} COMMIT;`), /FRENO: pagos_categorias ya tiene valores distintos/);
    await db.exec("ROLLBACK");
    await db.exec("DELETE FROM public.pagos_categorias WHERE slug = 'flores'");

    // Reaplicacion limpia
    await db.exec(`BEGIN; ${sqlMig} INSERT INTO supabase_migrations.schema_migrations VALUES ('20261230004000'); COMMIT;`);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias"), 42);
    assert.equal(await scalar("SELECT count(*)::int FROM public.pagos_categorias WHERE permitida"), 39);
  });

  await db.close();
  console.log("PASS test-habilitar-pagos-nuevos-productos-sql");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
