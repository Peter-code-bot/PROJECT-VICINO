/**
 * Las categorias de una publicacion cambian de una vez, y nunca se queda sin ninguna (20261227000200).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. categories, product_categories, el
 * indice de una sola principal, el tope de tres y las politicas salen de las migraciones que los
 * dejaron asi; los permisos de products_services son por columna, como en produccion. Cada llamada
 * entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-categorias-de-publicacion-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, darRol, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, nuevoProducto, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261227000200_categorias_de_publicacion_de_una_vez.sql";
const REVERSION = "docs/rollback/20261227000200_categorias_de_publicacion_de_una_vez_rollback.sql";
const FUNCION = "public.cambiar_categorias_de_publicacion(uuid,text[])";

const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);

async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = patron.exec(await migracion(archivo));
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

/** Lo que las migraciones de antes hicieron con las politicas de esas tablas, en orden. */
async function politicasDe(...tablas: string[]): Promise<string[]> {
  const deAntes = (await readdir(new URL("../supabase/migrations/", import.meta.url)))
    .filter((archivo) => /^\d{14}_.+\.sql$/.test(archivo) && archivo < path.basename(MIGRACION)).sort();
  const suyas = new RegExp(
    String.raw`^(?:create|alter|drop) policy (?:if exists )?"[^"]+"\s+on (?:public\.)?(?:${tablas.join("|")})\b[^;]*;`, "gim");
  return (await Promise.all(deAntes.map(migracion))).flatMap((sql) => sql.match(suyas) ?? []);
}

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  await db.exec(`${await trozo("20260320000001_extensions_enums.sql", /CREATE TYPE listing_status AS ENUM[^;]*;/)}
    alter table public.products_services
      add column titulo text, add column estatus public.listing_status default 'disponible';
    alter table public.products_services enable row level security;
    grant select (id, creador_id, titulo, estatus, is_hidden) on public.products_services to anon, authenticated;
    grant insert on public.products_services to authenticated;
    grant update (titulo, estatus) on public.products_services to authenticated;
    grant select (id, es_vendedor, is_hidden) on public.profiles to anon, authenticated;
    create policy "perfiles visibles" on public.profiles for select using (true);
    ${await trozo("20260320000003_categories.sql", /CREATE TABLE categories \([\s\S]*?\n\);/)}
    ${await trozo("20260529000001_product_categories_pivot_and_backfill.sql", /CREATE TABLE product_categories \([\s\S]*?\n\);/)}
    alter table public.categories enable row level security;
    alter table public.product_categories enable row level security;
    -- Los permisos por defecto de Supabase, que ninguna migracion quita: aqui mandan las politicas.
    grant all on public.categories, public.product_categories to anon, authenticated, service_role;`);
  await db.exec(await migracion("20260530000002_pivot_is_primary_and_max3.sql"));
  for (const politica of await politicasDe("products_services", "categories", "product_categories")) await db.exec(politica);
  await db.exec(`insert into public.categories (nombre, slug, icono, activo)
    select initcap(slug), slug, 'Tag', slug <> 'retirada'
      from unnest(array['comida', 'postres', 'regalos', 'ropa', 'hogar', 'arte', 'retirada']) as slug`);
  return db;
}

async function nuevoVendedor(db: PGlite): Promise<string> {
  const id = await nuevoPerfil(db);
  await db.query("update public.profiles set es_vendedor = true where id = $1", [id]);
  return id;
}

const cambiar = (db: PGlite, quien: string | null, id: string, slugs: (string | null)[] | null, rol?: "anon" | "service_role") =>
  comoUsuario(db, quien, () => db.query("select public.cambiar_categorias_de_publicacion($1, $2::text[])", [id, slugs]), rol);

/** Las guardadas, con la principal marcada: ["comida*", "postres"]. */
async function categoriasDe(db: PGlite, id: string): Promise<string[]> {
  const { rows } = await db.query<{ c: string }>(
    `select c.slug || case when pc.is_primary then '*' else '' end as c
       from public.product_categories pc join public.categories c on c.id = pc.categoria_id
      where pc.product_id = $1 order by pc.is_primary desc, c.slug`, [id]);
  return rows.map((fila) => fila.c);
}

/** Lo que manda la web sin la funcion: quita todas y escribe las nuevas (vender/actions.ts). */
const comoLaWebSinLaFuncion = (db: PGlite, quien: string, id: string, slugs: string[]) =>
  comoUsuario(db, quien, async () => {
    await db.query("delete from public.product_categories where product_id = $1", [id]);
    await db.query(
      `insert into public.product_categories (product_id, categoria_id, is_primary)
       select $1, c.id, c.slug = $2 from public.categories c where c.slug = any ($3::text[]) order by c.slug = $2 desc`,
      [id, slugs[0], slugs]);
  });

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const antes = await estado(db);
  const [vende, otra, admin] = [await nuevoVendedor(db), await nuevoVendedor(db), await nuevoPerfil(db)];
  await darRol(db, admin, "admin");
  const ajena = await nuevoProducto(db, otra);
  await comoLaWebSinLaFuncion(db, otra, ajena, ["ropa", "arte"]);

  /** Una publicacion de `vende` con esas categorias. */
  const conCategorias = async (...slugs: string[]) => {
    const id = await nuevoProducto(db, vende);
    if (slugs.length > 0) await comoLaWebSinLaFuncion(db, vende, id, slugs);
    return id;
  };

  await check("la migracion se aplica, y otra vez sobre si misma", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
    // Solo agrega la funcion: ni un permiso ni una politica de las tablas cambia.
    assert.deepEqual(despues.permisos, antes.permisos);
    assert.deepEqual(despues.funciones.filter((f) => f.firma !== FUNCION), antes.funciones);
    const nueva = despues.funciones.find((f) => f.firma === FUNCION);
    assert.equal(nueva?.permisos, "authenticated:EXECUTE postgres:EXECUTE");
    assert.match(nueva?.forma ?? "", /^f v /, "corre con los permisos de quien llama");
  });

  await check("al crear: la primera de la lista es la principal", async () => {
    const id = await conCategorias();
    await cambiar(db, vende, id, ["postres", "comida", "regalos"]);
    assert.deepEqual(await categoriasDe(db, id), ["postres*", "comida", "regalos"]);
    const una = await conCategorias();
    await cambiar(db, vende, una, ["hogar"]);
    assert.deepEqual(await categoriasDe(db, una), ["hogar*"]);
  });

  await check("al editar: cambia la principal, quita, agrega y acepta otras tres", async () => {
    const id = await conCategorias("comida", "postres");
    for (const [pedidas, quedan] of [
      [["postres", "comida"], ["postres*", "comida"]],
      [["regalos", "postres", "comida"], ["regalos*", "comida", "postres"]],
      [["comida", "regalos", "postres"], ["comida*", "postres", "regalos"]],
      [["ropa", "hogar", "arte"], ["ropa*", "arte", "hogar"]],
      [["arte"], ["arte*"]],
      [["comida"], ["comida*"]],
      [["comida"], ["comida*"]],
    ] as const) {
      await cambiar(db, vende, id, [...pedidas]);
      assert.deepEqual(await categoriasDe(db, id), quedan, pedidas.join(", "));
    }
  });

  await check("las que se quedan no se vuelven a escribir, y las de otras publicaciones no se tocan", async () => {
    const [id, vecina] = [await conCategorias("comida", "postres"), await conCategorias("comida", "postres")];
    await db.exec("update public.product_categories set created_at = '2026-01-01'");
    await cambiar(db, vende, id, ["postres", "ropa"]);
    const { rows } = await db.query<{ slug: string; vieja: boolean }>(
      `select c.slug, pc.created_at = '2026-01-01' as vieja from public.product_categories pc
         join public.categories c on c.id = pc.categoria_id where pc.product_id = $1 order by 1`, [id]);
    assert.deepEqual(rows, [{ slug: "postres", vieja: true }, { slug: "ropa", vieja: false }]);
    assert.deepEqual(await categoriasDe(db, vecina), ["comida*", "postres"]);
    assert.deepEqual(await categoriasDe(db, ajena), ["ropa*", "arte"]);
  });

  await check("sin repetir, de una a tres: otra lista da un error claro y no cambia nada", async () => {
    const id = await conCategorias("comida", "postres");
    for (const lista of [null, [], [null], ["ropa", null], ["ropa", "ropa"], ["ropa", "hogar", "arte", "regalos"]]) {
      await esperaError(cambiar(db, vende, id, lista), /^Elige de una a tres categorías, sin repetir\.$/, "22023");
      assert.deepEqual(await categoriasDe(db, id), ["comida*", "postres"], JSON.stringify(lista));
    }
  });

  await check("una categoria que no existe, o que ya no esta activa, no cambia nada", async () => {
    const id = await conCategorias("comida", "postres");
    for (const lista of [["no-existe"], ["ropa", "no-existe"], [""], ["retirada"], ["ropa", "retirada"], ["ROPA"]]) {
      await esperaError(cambiar(db, vende, id, lista), /^Una de esas categorías ya no está disponible\. Elige otra\.$/, "22023");
      assert.deepEqual(await categoriasDe(db, id), ["comida*", "postres"], JSON.stringify(lista));
    }
    // Un admin ve las inactivas: en su publicacion tampoco entran.
    const suya = await nuevoProducto(db, admin);
    await esperaError(cambiar(db, admin, suya, ["retirada"]), /ya no está disponible/, "22023");
  });

  await check("la de otra persona, una eliminada o una que no existe: el mismo error y nada cambia", async () => {
    const eliminada = await conCategorias("comida");
    await db.query("update public.products_services set estatus = 'eliminado' where id = $1", [eliminada]);
    for (const [quien, id] of [[vende, ajena], [admin, ajena], [vende, eliminada], [vende, randomUUID()], [null, ajena]] as const) {
      await esperaError(cambiar(db, quien, id, ["hogar"]), /^Esa publicación no está disponible o no te pertenece\.$/, "P0002");
    }
    assert.deepEqual(await categoriasDe(db, ajena), ["ropa*", "arte"]);
    assert.deepEqual(await categoriasDe(db, eliminada), ["comida*"]);
  });

  await check("sin cuenta no se puede llamar", async () => {
    const id = await conCategorias("comida");
    for (const rol of ["anon", "service_role"] as const) {
      await esperaError(cambiar(db, null, id, ["ropa"], rol), /permission denied for function cambiar_categorias_de_publicacion/, "42501");
    }
    assert.deepEqual(await categoriasDe(db, id), ["comida*"]);
  });

  await check("si falla a la mitad, se quedan las que habia", async () => {
    const id = await conCategorias("comida", "postres");
    await db.exec(`create function public.falla_a_la_mitad() returns trigger language plpgsql as $$ begin raise exception 'a la mitad'; end $$;
      create trigger falla_a_la_mitad before insert on public.product_categories for each row execute function public.falla_a_la_mitad()`);
    try {
      await esperaError(cambiar(db, vende, id, ["ropa", "hogar"]), /a la mitad/);
    } finally {
      await db.exec("drop trigger falla_a_la_mitad on public.product_categories; drop function public.falla_a_la_mitad()");
    }
    assert.deepEqual(await categoriasDe(db, id), ["comida*", "postres"]);
  });

  await check("en pausa y con el modo vendedor apagado, las suyas se siguen pudiendo editar", async () => {
    const id = await conCategorias("comida");
    await db.query("update public.products_services set estatus = 'pausado' where id = $1", [id]);
    await db.query("update public.profiles set es_vendedor = false where id = $1", [vende]);
    await cambiar(db, vende, id, ["ropa"]);
    await db.query("update public.profiles set es_vendedor = true where id = $1", [vende]);
    assert.deepEqual(await categoriasDe(db, id), ["ropa*"]);
  });

  await check("toma la publicacion antes de leer ni escribir sus categorias: dos cambios a la vez no se mezclan", async () => {
    // PGlite tiene una sola conexion: el orden se comprueba en la definicion.
    const { rows } = await db.query<{ cuerpo: string }>("select prosrc as cuerpo from pg_proc where oid = $1::regprocedure", [FUNCION]);
    const cuerpo = (rows[0]?.cuerpo ?? "").replace(/--.*$/gm, "").replace(/\s+/g, " ");
    const lugares = ["FOR NO KEY UPDATE", "UPDATE public.product_categories", "DELETE FROM public.product_categories",
      "INSERT INTO public.product_categories"].map((que) => cuerpo.indexOf(que));
    assert.ok(lugares.every((lugar, i) => lugar > (lugares[i - 1] ?? 0)), lugares.join(", "));
    // Lo unico que quita son filas de esa publicacion que no van en la lista nueva.
    assert.deepEqual(cuerpo.match(/DELETE FROM[^;]*;/g), [
      "DELETE FROM public.product_categories pc WHERE pc.product_id = p_publicacion AND pc.categoria_id <> ALL (v_ids);",
    ]);
  });

  await check("la web que no usa la funcion sigue igual, con el tope de tres y una sola principal", async () => {
    const id = await conCategorias("comida", "postres");
    await comoLaWebSinLaFuncion(db, vende, id, ["ropa", "hogar", "arte"]);
    assert.deepEqual(await categoriasDe(db, id), ["ropa*", "arte", "hogar"]);
    const agregar = (producto: string, principal: boolean) => comoUsuario(db, vende, () => db.query(
      "insert into public.product_categories (product_id, categoria_id, is_primary) select $1, id, $2 from public.categories where slug = 'comida'",
      [producto, principal]));
    await esperaError(agregar(id, false), /Max 3 categorias por producto/);
    await esperaError(agregar(await conCategorias("ropa"), true), /product_categories_one_primary/, "23505");
    await esperaError(agregar(ajena, false), /row-level security policy/, "42501");
  });

  await check("la reversion deja todo como estaba, y se puede repetir", async () => {
    const id = await conCategorias();
    await cambiar(db, vende, id, ["postres", "comida"]);
    await revertir(db, REVERSION);
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
    assert.deepEqual(await categoriasDe(db, id), ["postres*", "comida"], "lo guardado se queda");
  });

  await check("si ya hay otra version de la funcion, se detiene sin tocarla", async () => {
    await db.exec(`create function public.cambiar_categorias_de_publicacion(p_publicacion uuid, p_categorias text[])
      returns void language plpgsql as $$ begin null; end $$`);
    const conOtra = await estado(db);
    await esperaError(aplicar(db, MIGRACION), /^FRENO: cambiar_categorias_de_publicacion ya existe con otro cuerpo/);
    assert.deepEqual(await estado(db), conOtra);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
