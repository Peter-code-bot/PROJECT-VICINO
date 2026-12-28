/**
 * La copia de la galeria de una publicacion (media_assets) se escribe de una vez, y sale de lo que la publicacion tiene
 * guardado (20261231005300).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. media_assets y las politicas salen de las migraciones que
 * las dejaron asi. Cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-copia-de-la-galeria-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { VIDEO_EXT_RE } from "../apps/web/lib/video-thumbnail";
import { comoUsuario, darRol, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, nuevoProducto, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261231005300_copia_de_la_galeria_de_una_vez.sql";
const REVERSION = "docs/rollback/20261231005300_copia_de_la_galeria_de_una_vez_rollback.sql";
const FUNCION = "public.copiar_galeria_de_publicacion(uuid)";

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
  // Las tres «Owner … media» se crearon a mano en el panel: ninguna migracion las crea, y dicen lo mismo.
  return (await Promise.all(deAntes.map(migracion))).flatMap((sql) => sql.match(suyas) ?? []).filter((sql) => !/"Owner \w+ media"/.test(sql));
}

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  await db.exec(`${await trozo("20260320000001_extensions_enums.sql", /CREATE TYPE listing_status AS ENUM[^;]*;/)}
    alter table public.products_services
      add column if not exists tipo text not null default 'producto', add column if not exists galeria_imagenes text[] default '{}',
      add column estatus public.listing_status default 'disponible';
    alter table public.products_services enable row level security;
    grant select (id, creador_id, tipo, estatus, galeria_imagenes, is_hidden) on public.products_services to anon, authenticated;
    grant update (galeria_imagenes, estatus) on public.products_services to authenticated;
    grant select (id, es_vendedor, is_hidden) on public.profiles to anon, authenticated;
    create policy "perfiles visibles" on public.profiles for select using (true);
    drop table if exists public.media_assets;
    ${await migracion("20260320000006_media_assets.sql")}
    -- Las politicas de media_assets tambien miran resenas y chats.
    grant select (id, reviewer_id, visible) on public.reviews to authenticated;
    -- Los permisos por defecto de Supabase, que ninguna migracion quita: aqui mandan las politicas.
    grant all on public.media_assets to anon, authenticated, service_role;`);
  for (const politica of await politicasDe("products_services")) await db.exec(politica);
  for (const politica of (await politicasDe("media_assets")).slice(4)) await db.exec(politica);
  return db;
}

const URL_DE = (nombre: string) => `https://proyecto.invalid/storage/v1/object/public/product-media/quien/${nombre}`;
const [UNA, DOS, TRES, VIDEO] = ["una.webp", "dos.webp", "tres.webp", "toma.mp4"].map(URL_DE) as [string, string, string, string];

const copiar = (db: PGlite, quien: string | null, id: string, rol?: "anon" | "service_role") =>
  comoUsuario(db, quien, () => db.query("select public.copiar_galeria_de_publicacion($1)", [id]), rol);

/** La copia guardada, en su orden. */
async function copiaDe(db: PGlite, id: string) {
  const { rows } = await db.query<{ c: string }>(
    `select owner_type || ' ' || type || ' ' || order_index || ' ' || url_original as c from public.media_assets where owner_id = $1 order by order_index, 1`, [id]);
  return rows.map((fila) => fila.c);
}
const comoCopia = (urls: string[], tipo = "producto") => urls.map((url, i) => `${tipo} ${VIDEO_EXT_RE.test(url) ? "video" : "image"} ${i} ${url}`);

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const antes = await estado(db);
  const [vende, otra, admin] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  await db.exec("update public.profiles set es_vendedor = true");
  await darRol(db, admin, "admin");

  /** Una publicacion con esas fotos, todavia sin copia. */
  const con = async (fotos: (string | null)[] | null, dueno = vende, tipo = "producto") => {
    const id = await nuevoProducto(db, dueno);
    await db.query("update public.products_services set galeria_imagenes = $2::text[], tipo = $3 where id = $1", [id, fotos, tipo]);
    return id;
  };
  const poner = (id: string, fotos: string[]) => db.query("update public.products_services set galeria_imagenes = $2::text[] where id = $1", [id, fotos]);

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
    assert.match(nueva?.forma ?? "", /^f v search_path="" /, "corre con los permisos de quien llama");
  });

  await check("deja la copia igual a la galeria, en su orden, y otra vez da lo mismo", async () => {
    const id = await con([UNA, VIDEO, DOS]);
    for (const fotos of [[UNA, VIDEO, DOS], [DOS, UNA], [TRES], [TRES], []]) {
      await poner(id, fotos);
      await copiar(db, vende, id);
      assert.deepEqual(await copiaDe(db, id), comoCopia(fotos));
    }
    const [servicio, sinLista, conHueco] = [await con([UNA], vende, "servicio"), await con(null), await con([UNA, null])];
    for (const cual of [servicio, sinLista, conHueco]) await copiar(db, vende, cual);
    assert.deepEqual([await copiaDe(db, servicio), await copiaDe(db, sinLista), await copiaDe(db, conHueco)], [comoCopia([UNA], "servicio"), [], comoCopia([UNA])]);
  });

  await check("dice que es video con la misma regla que la web", async () => {
    const fotos = ["a.mp4", "a.MOV", "a.webm?x=1", "a.webm?x=1#t=0.1", "a.mp4#t=1", "a.mp4.jpg", "mp4", "a.jpg?v=a.mp4", "a.webp"].map(URL_DE);
    const id = await con(fotos);
    await copiar(db, vende, id);
    assert.deepEqual(await copiaDe(db, id), comoCopia(fotos));
  });

  await check("no toca la copia de otra publicacion, ni los medios de un perfil o un chat", async () => {
    const [id, vecina] = [await con([UNA]), await con([DOS])];
    for (const cual of [id, vecina]) await copiar(db, vende, cual);
    await db.query("insert into public.media_assets (owner_type, owner_id, type, url_original) values ('profile', $1, 'image', $2)", [id, TRES]);
    await poner(id, [VIDEO]);
    await copiar(db, vende, id);
    assert.deepEqual(await copiaDe(db, vecina), comoCopia([DOS]));
    assert.deepEqual((await copiaDe(db, id)).sort(), [`producto video 0 ${VIDEO}`, `profile image 0 ${TRES}`]);
  });

  await check("la de otra persona, una eliminada o una que no existe: el mismo error y nada cambia", async () => {
    const [ajena, eliminada] = [await con([UNA], otra), await con([UNA])];
    await copiar(db, otra, ajena);
    await copiar(db, vende, eliminada);
    await poner(ajena, [DOS]);
    await db.query("update public.products_services set estatus = 'eliminado', galeria_imagenes = '{}' where id = $1", [eliminada]);
    for (const [quien, id] of [[vende, ajena], [admin, ajena], [vende, eliminada], [vende, randomUUID()], [null, ajena]] as const) {
      await esperaError(copiar(db, quien, id), /^Esa publicación no está disponible o no te pertenece\.$/, "P0002");
    }
    for (const id of [ajena, eliminada]) assert.deepEqual(await copiaDe(db, id), comoCopia([UNA]));
    for (const rol of ["anon", "service_role"] as const) {
      await esperaError(copiar(db, null, ajena, rol), /permission denied for function copiar_galeria_de_publicacion/, "42501");
    }
  });

  await check("si falla a la mitad, se queda la copia que habia", async () => {
    const id = await con([UNA, DOS]);
    await copiar(db, vende, id);
    await poner(id, [TRES]);
    await db.exec(`create function public.falla_a_la_mitad() returns trigger language plpgsql as $$ begin raise exception 'a la mitad'; end $$;
      create trigger falla_a_la_mitad before insert on public.media_assets for each row execute function public.falla_a_la_mitad()`);
    try {
      await esperaError(copiar(db, vende, id), /a la mitad/);
    } finally {
      await db.exec("drop trigger falla_a_la_mitad on public.media_assets; drop function public.falla_a_la_mitad()");
    }
    assert.deepEqual(await copiaDe(db, id), comoCopia([UNA, DOS]));
  });

  await check("aparta la publicacion antes de tocar la copia: dos guardados a la vez no se mezclan", async () => {
    // PGlite tiene una sola conexion: el orden se comprueba en la definicion.
    const { rows } = await db.query<{ cuerpo: string }>("select prosrc as cuerpo from pg_proc where oid = $1::regprocedure", [FUNCION]);
    const cuerpo = (rows[0]?.cuerpo ?? "").replace(/--.*$/gm, "").replace(/\s+/g, " ");
    const lugares = ["FOR NO KEY UPDATE", "DELETE FROM public.media_assets", "INSERT INTO public.media_assets"].map((que) => cuerpo.indexOf(que));
    assert.ok(lugares.every((lugar, i) => lugar > (lugares[i - 1] ?? 0)), lugares.join(", "));
    assert.deepEqual(cuerpo.match(/DELETE FROM[^;]*;/g), [
      "DELETE FROM public.media_assets m WHERE m.owner_id = p_publicacion AND m.owner_type IN ('producto', 'servicio');",
    ]);
  });

  await check("la web que no usa la funcion sigue escribiendo la copia en dos pasos", async () => {
    const id = await con([UNA]);
    const aMano = (quien: string) => comoUsuario(db, quien, async () => {
      await db.query("delete from public.media_assets where owner_id = $1 and owner_type in ('producto', 'servicio')", [id]);
      await db.query("insert into public.media_assets (owner_type, owner_id, type, url_original, order_index) values ('producto', $1, 'image', $2, 0)", [id, UNA]);
    });
    await aMano(vende);
    assert.deepEqual(await copiaDe(db, id), comoCopia([UNA]));
    await esperaError(aMano(otra), /row-level security policy/, "42501");
  });

  await check("la reversion deja todo como estaba, y se puede repetir", async () => {
    const id = await con([UNA]);
    await copiar(db, vende, id);
    await revertir(db, REVERSION);
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
    assert.deepEqual(await copiaDe(db, id), comoCopia([UNA]), "lo copiado se queda");
  });

  await check("si ya hay otra version de la funcion, se detiene sin tocarla", async () => {
    await db.exec("create function public.copiar_galeria_de_publicacion(p_publicacion uuid) returns void language plpgsql as $$ begin null; end $$");
    const conOtra = await estado(db);
    await esperaError(aplicar(db, MIGRACION), /^FRENO: copiar_galeria_de_publicacion ya existe con otro cuerpo/);
    assert.deepEqual(await estado(db), conOtra);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
