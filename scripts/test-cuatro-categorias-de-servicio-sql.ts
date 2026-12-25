/**
 * Cuatro categorias de servicio nuevas (20261228000100), en la base y en la lista compartida con la web.
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Las tablas, sus politicas y las 42
 * categorias de antes salen de las migraciones que las dejaron asi. Cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-cuatro-categorias-de-servicio-sql.ts
 */
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { CATEGORIES } from "../packages/shared/src/constants/categories";
import { COMMUNITY_CATEGORIES } from "../packages/shared/src/constants/community-categories";
import { comoUsuario, esperaError, extraerFuncion, nuevaComunidad, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, nuevoProducto, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261228000100_cuatro_categorias_de_servicio.sql";
const REVERSION = "docs/rollback/20261228000100_cuatro_categorias_de_servicio_rollback.sql";
const NUEVAS = ["servicios-belleza", "servicios-automotriz", "servicios-mascotas", "profesionistas"];
const DE_20261230 = [
  "abarrotes", "flores", "calzado", "videojuegos-consolas", "bicicletas-movilidad",
  "instrumentos-musicales", "materiales-construccion-menudeo", "productos-limpieza",
  "autopartes-accesorios", "papeleria", "coleccionables", "empaques-desechables",
  "servicios-eventos", "reparacion-tecnologia", "construccion-remodelacion",
  "impresion-rotulacion", "lavanderia-tintoreria", "turismo-hospedaje", "paqueteria-mensajeria",
  "servicios-limpieza", "jardineria-paisajismo", "marketing-publicidad",
  "cuidado-personas", "costura-confeccion", "otros-servicios",
];
const ordenadas = (lista: readonly string[]) => [...lista].sort();

const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);

async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = patron.exec(await migracion(archivo));
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const comunidades = await migracion("20261014054500_comunidades_categorias_foto.sql");
  const editarIdentidad = extraerFuncion(comunidades, "public.editar_identidad_comunidad");
  assert.ok(editarIdentidad);
  const piezas = [
    `alter table public.products_services add column titulo text, add column estatus text default 'disponible', add column categoria text;
     grant select, insert, update on public.products_services to authenticated;`,
    // Las categorias, tal como las fueron dejando sus migraciones.
    await migracion("20260320000003_categories.sql"),
    (await migracion("20260411000001_expand_categories.sql")),
    await migracion("20260411000005_proveedores_mayoreo.sql"),
    await migracion("20260819000003_categoria_deportes_aventura.sql"),
    await trozo("20260826160000_reconciliar_columnas_y_categorias_fuera_de_banda.sql", /INSERT INTO public\.categories [\s\S]*?;/),
    await migracion("20260826253000_renombrar_postres_a_dulces.sql"),
    // Las de una publicacion, y la funcion que las cambia.
    await trozo("20260529000001_product_categories_pivot_and_backfill.sql", /CREATE TABLE product_categories \([\s\S]*?\n\);/),
    `alter table public.product_categories enable row level security;
     create policy suyas on public.product_categories for all to authenticated using (true) with check (true);
     -- Los permisos por defecto de Supabase, que ninguna migracion quita: aqui mandan las politicas.
     grant all on public.categories, public.product_categories to anon, authenticated, service_role;`,
    await migracion("20260530000002_pivot_is_primary_and_max3.sql"),
    await migracion("20261227000200_categorias_de_publicacion_de_una_vez.sql"),
    // Las de las comunidades: el arnes trae dos de muestra.
    "delete from public.community_categories; alter table public.community_categories add foreign key (source_category_id) references public.categories (id);",
    ...(comunidades.match(/INSERT INTO public\.community_categories[\s\S]*?;/g) ?? []),
    editarIdentidad,
    "grant execute on function public.editar_identidad_comunidad(uuid, text, text) to authenticated;",
  ];
  for (const sql of piezas) await db.exec(sql);
  return db;
}

type Fila = { slug: string; nombre: string; icono: string; orden: number; activo: boolean; comunidad: string | null; en_comunidades: boolean | null };

/** Todas las categorias, con lo que dice de cada una la lista de las comunidades. */
async function categorias(db: PGlite): Promise<Fila[]> {
  return (await db.query<Fila>(
    `select c.slug, c.nombre, c.icono, c.orden, c.activo, cc.nombre as comunidad, cc.activo as en_comunidades
       from public.categories c left join public.community_categories cc on cc.source_category_id = c.id and cc.id = c.slug
      order by c.orden, c.slug`)).rows;
}

const visibles = async (db: PGlite, rol: "anon" | "authenticated", tabla: "categories" | "community_categories") =>
  (await comoUsuario(db, null, () => db.query<{ slug: string }>(
    `select ${tabla === "categories" ? "slug" : "id"} as slug from public.${tabla} order by 1`), rol)).rows.map((f) => f.slug);

const cambiar = (db: PGlite, quien: string, id: string, slugs: string[]) =>
  comoUsuario(db, quien, () => db.query("select public.cambiar_categorias_de_publicacion($1, $2::text[])", [id, slugs]));

const ponerEnComunidad = (db: PGlite, quien: string, id: string, slug: string) =>
  comoUsuario(db, quien, () => db.query("select public.editar_identidad_comunidad($1, $2, null)", [id, slug]));

async function guardadas(db: PGlite, id: string): Promise<string[]> {
  return (await db.query<{ slug: string }>(
    `select c.slug from public.product_categories pc join public.categories c on c.id = pc.categoria_id
      where pc.product_id = $1 order by pc.is_primary desc, c.slug`, [id])).rows.map((f) => f.slug);
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const [permisosAntes, antes] = [await estado(db), await categorias(db)];
  const persona = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, persona);
  const deAntes = await nuevoProducto(db, persona);
  await cambiar(db, persona, deAntes, ["salud-terapias", "belleza"]);

  await check("antes de aplicarla no se puede usar ninguna de las cuatro", async () => {
    assert.deepEqual(ordenadas(antes.map((f) => f.slug)), ordenadas(CATEGORIES.map((c) => c.slug).filter((slug) => !NUEVAS.includes(slug) && !DE_20261230.includes(slug))));
    for (const slug of NUEVAS) {
      await esperaError(cambiar(db, persona, deAntes, [slug]), /ya no está disponible/, "22023");
      await esperaError(ponerEnComunidad(db, persona, comunidad, slug), /Elige una categoria valida/, "22023");
    }
  });

  await check("agrega las cuatro al final, activas y en las dos listas, y nada más", async () => {
    await aplicar(db, MIGRACION);
    const todas = await categorias(db);
    assert.deepEqual(todas.filter((f) => !NUEVAS.includes(f.slug)), antes, "las de antes no cambian");
    const nuevas = todas.filter((f) => NUEVAS.includes(f.slug));
    assert.equal(nuevas.length, NUEVAS.length);
    assert.ok(nuevas.every((f) => f.activo && f.en_comunidades && f.comunidad === f.nombre), JSON.stringify(nuevas));
    assert.ok(Math.min(...nuevas.map((f) => f.orden)) > Math.max(...antes.map((f) => f.orden)));
    assert.equal(new Set(nuevas.map((f) => f.orden)).size, NUEVAS.length, "cada una con su lugar");
    const permisos = await estado(db);
    assert.deepEqual([permisos.funciones, permisos.permisos], [permisosAntes.funciones, permisosAntes.permisos]);
  });

  await check("la base y la lista de la web dicen lo mismo", async () => {
    const enLaBase = (await categorias(db)).filter((f) => NUEVAS.includes(f.slug)).map(({ slug, nombre, icono }) => ({ slug, nombre, icono }));
    const enLaWeb = NUEVAS.map((slug) => {
      const categoria = CATEGORIES.find((c) => c.slug === slug);
      assert.ok(categoria && categoria.type === "servicio", slug);
      return { slug, nombre: categoria.name, icono: categoria.icon };
    });
    assert.deepEqual(enLaBase, enLaWeb);
    const lasDeComunidades = await visibles(db, "authenticated", "community_categories");
    assert.deepEqual(COMMUNITY_CATEGORIES.filter((c) => !DE_20261230.includes(c.id) && !lasDeComunidades.includes(c.id)), [], "todo lo que ofrece la web al fundar hasta 20261228 existe");
  });

  await check("aplicarla otra vez no cambia nada", async () => {
    const [una, categoriasDeUna] = [await estado(db), await categorias(db)];
    await aplicar(db, MIGRACION);
    assert.deepEqual([await estado(db), await categorias(db)], [una, categoriasDeUna]);
  });

  await check("se publica en ellas y una comunidad las elige; lo publicado sigue donde estaba", async () => {
    for (const slug of NUEVAS) {
      const id = await nuevoProducto(db, persona);
      await cambiar(db, persona, id, [slug, "otros"]);
      assert.deepEqual(await guardadas(db, id), [slug, "otros"]);
      await ponerEnComunidad(db, persona, comunidad, slug);
    }
    assert.deepEqual(await guardadas(db, deAntes), ["salud-terapias", "belleza"]);
  });

  await check("las ve cualquiera, y nadie las escribe desde la web", async () => {
    for (const rol of ["anon", "authenticated"] as const) {
      for (const tabla of ["categories", "community_categories"] as const) {
        const lista = await visibles(db, rol, tabla);
        assert.deepEqual(NUEVAS.filter((slug) => !lista.includes(slug)), [], `${rol} en ${tabla}`);
      }
    }
    const escribir = (sql: string) => comoUsuario(db, persona, () => db.query(sql));
    await esperaError(escribir("insert into public.categories (nombre, slug, icono) values ('Otra', 'otra', 'Tag')"), /row-level security/, "42501");
    await escribir("update public.categories set nombre = 'Otra' where slug = 'profesionistas'");
    await escribir("delete from public.categories where slug = 'profesionistas'");
    await esperaError(escribir("update public.community_categories set nombre = 'Otra' where id = 'profesionistas'"), /permission denied/, "42501");
    assert.equal((await categorias(db)).find((f) => f.slug === "profesionistas")?.nombre, "Profesionistas");
  });

  await check("la reversión las esconde sin quitar nada, y se puede repetir", async () => {
    const id = await nuevoProducto(db, persona);
    await cambiar(db, persona, id, ["servicios-mascotas"]);
    await revertir(db, REVERSION);
    await revertir(db, REVERSION);
    const todas = await categorias(db);
    assert.deepEqual(todas.filter((f) => f.activo), antes);
    assert.ok(todas.filter((f) => NUEVAS.includes(f.slug)).every((f) => !f.activo && !f.en_comunidades));
    assert.deepEqual(await estado(db), permisosAntes);
    assert.deepEqual(await guardadas(db, id), ["servicios-mascotas"], "lo publicado en ellas conserva la suya");
    for (const tabla of ["categories", "community_categories"] as const) {
      const lista = await visibles(db, "anon", tabla);
      assert.deepEqual(NUEVAS.filter((slug) => lista.includes(slug)), []);
    }
    await esperaError(cambiar(db, persona, deAntes, ["profesionistas"]), /ya no está disponible/, "22023");
  });

  await check("después de la reversión se puede volver a aplicar", async () => {
    await aplicar(db, MIGRACION);
    assert.ok((await categorias(db)).filter((f) => NUEVAS.includes(f.slug)).every((f) => f.activo && f.en_comunidades));
    await cambiar(db, persona, deAntes, ["profesionistas"]);
    assert.deepEqual(await guardadas(db, deAntes), ["profesionistas"]);
  });

  await check("si uno de esos nombres de liga ya es de otra categoría, se detiene sin tocar nada", async () => {
    const otra = await base();
    await otra.exec("insert into public.categories (nombre, slug, icono) values ('Consultores', 'profesionistas', 'Tag')");
    const comoEstaba = await categorias(otra);
    await esperaError(aplicar(otra, MIGRACION), /^FRENO: ya hay otra categoría con ese slug: profesionistas \(Consultores\)/);
    assert.deepEqual(await categorias(otra), comoEstaba);
    await otra.close();
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
