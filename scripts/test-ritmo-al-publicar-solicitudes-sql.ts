// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231007200_ritmo_al_publicar_solicitudes: una cuenta publica hasta 30 solicitudes por minuto. Repetir una operacion que ya
// quedo no cuenta, un intento rechazado tampoco, y cada cuenta lleva la suya.
//
// Las tablas, sus reglas y la funcion salen de las migraciones que las crearon (lib/pglite-solicitudes.ts). PGlite es una sola
// conexion: que dos publicaciones a la vez se cuenten una detras de otra no se prueba aqui.
//
//   pnpm exec tsx scripts/test-ritmo-al-publicar-solicitudes-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";
import { crearBaseQuePublica, FIRMA_DE_PUBLICAR, PUBLICAR } from "./lib/pglite-solicitudes";

const NOMBRE = "20261231007200_ritmo_al_publicar_solicitudes";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const POR_MINUTO = 30;
const MUCHAS = /muchas solicitudes seguidas/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseQuePublica();
  try {
    const [ana, beto] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    const antes = await estado(db);
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const publica = async (quien: string, id = randomUUID()) =>
      (await comoUsuario(db, quien, () => db.query<{ id: string }>(PUBLICAR, [id, "Busco silla"]))).rows[0]!.id;
    const noPublica = (quien: string, id = randomUUID()) =>
      comoUsuario(db, quien, () => rechaza(db, PUBLICAR, [id, "Busco silla"], "PT429", MUCHAS));
    const llena = async (quien: string) => {
      const ids: string[] = [];
      while (ids.length < POR_MINUTO) ids.push(await publica(quien));
      return ids;
    };
    const cuantas = async (quien: string) =>
      (await db.query("select 1 from public.purchase_requests where buyer_id = $1", [quien])).rows.length;

    await check("se aplica, y otra vez encima; solo cambia la funcion que publica, con los mismos permisos", async () => {
      assert.doesNotMatch(await leerDelRepo(MIGRACION), /delete|drop|truncate/i);
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.permisos, antes.permisos);
      const cambiaron = despues.funciones.filter((f, i) => JSON.stringify(f) !== JSON.stringify(antes.funciones[i]));
      assert.equal(cambiaron.length, 1);
      assert.match(cambiaron[0]!.firma, /^vicino_guard\.create_purchase_request_v2\(/);
      assert.equal(cambiaron[0]!.permisos, antes.funciones.find((f) => f.firma === cambiaron[0]!.firma)?.permisos);
    });

    await prueba(`entran ${POR_MINUTO} en un minuto, la siguiente no, y no deja nada a medias`, async () => {
      await llena(ana);
      const id = randomUUID();
      await noPublica(ana, id);
      assert.equal(await cuantas(ana), POR_MINUTO);
      assert.equal((await db.query("select 1 from vicino_guard.request_creation_operations where operation_id = $1", [id])).rows.length, 0);
      // La cuenta es de cada quien.
      await publica(beto);
    });

    await prueba("pasado el minuto, el mismo intento se publica", async () => {
      await llena(ana);
      const id = randomUUID();
      await noPublica(ana, id);
      await db.query("update vicino_guard.request_creation_operations set created_at = now() - interval '61 seconds' where buyer_id = $1", [ana]);
      assert.equal(await publica(ana, id), id);
    });

    await prueba("repetir la misma operacion no gasta, y con el tope lleno sigue contestando su id", async () => {
      const primera = await publica(ana);
      for (let vez = 0; vez < POR_MINUTO + 5; vez++) assert.equal(await publica(ana, primera), primera);
      for (let n = 1; n < POR_MINUTO; n++) await publica(ana);
      await noPublica(ana);
      assert.equal(await publica(ana, primera), primera);
      assert.equal(await cuantas(ana), POR_MINUTO);
    });

    await prueba("un intento rechazado no gasta, y con el tope lleno cada rechazo sigue diciendo lo suyo", async () => {
      const MAL = PUBLICAR.replace("array['hogar']", "array['no-existe']");
      const mala = () => comoUsuario(db, ana, () => rechaza(db, MAL, [randomUUID(), "Busco silla"], "22023", /Categorias invalidas/));
      for (let vez = 0; vez < 5; vez++) await mala();
      await llena(ana);
      await mala();
      await db.query("update public.profiles set is_hidden = true where id = $1", [ana]);
      await comoUsuario(db, ana, () => rechaza(db, PUBLICAR, [randomUUID(), "Busco silla"], "42501", /no puede publicar/));
    });

    await prueba("quitar una solicitud no devuelve lugar", async () => {
      await llena(ana);
      await db.query("delete from public.purchase_requests where buyer_id = $1", [ana]);
      await noPublica(ana);
    });

    await check("si la funcion es otra no se aplica, ni se regresa", async () => {
      const otra = `create or replace function vicino_guard.create_purchase_request_v2(operation_id uuid,request_title text,request_lat float8,
        request_lng float8,category_slugs text[],request_description text default null,request_budget numeric default null,
        request_image_url text default null,expiry_hours integer default 72)
        returns uuid language plpgsql security definer set search_path = '' as $$ begin return null; end $$;`;
      for (const [mover, dice] of [[() => aplicar(db, MIGRACION), /no es la revisada/], [() => revertir(db, REVERSION), /cambio despues/]] as const) {
        const { rows } = await db.query<{ def: string }>(
          `select pg_get_functiondef('vicino_guard.create_purchase_request_v2${FIRMA_DE_PUBLICAR}'::regprocedure) as def`);
        await db.exec(otra);
        await assert.rejects(mover(), dice);
        await db.exec(rows[0]!.def);
      }
    });

    await check("el regreso deja todo como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      const aplicada = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await deshaciendo(db, async () => { await llena(ana); await publica(ana); });
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
