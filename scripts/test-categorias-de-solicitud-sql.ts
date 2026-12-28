// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231007100_categorias_de_una_solicitud_con_su_funcion: las categorias de una solicitud se guardan con
// create_purchase_request_v2, y leerlas y publicar siguen igual.
//
// Las tablas, sus reglas, sus permisos y la funcion salen de las migraciones que los crearon (lib/pglite-solicitudes.ts).
//
//   pnpm exec tsx scripts/test-categorias-de-solicitud-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";
import { crearBaseQuePublica, FIRMA_DE_PUBLICAR as FIRMA, PUBLICAR } from "./lib/pglite-solicitudes";

const NOMBRE = "20261231007100_categorias_de_una_solicitud_con_su_funcion";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const AGREGAR = "insert into public.purchase_request_categories (request_id, categoria_id) values ($1, $2)";
const CUANTAS = "select categoria_id from public.purchase_request_categories where request_id = $1";
const NO_PUEDE = /permission denied for table purchase_request_categories/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseQuePublica();
  try {
    await aplicar(db, "supabase/migrations/20261231005000_una_solicitud_se_publica_con_su_funcion.sql");
    const [duena, beto] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    const otra = randomUUID();
    await db.query("insert into public.categories (id, slug, nombre, activo) values ($1, 'comida', 'Comida', true)", [otra]);
    const antes = await estado(db);
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const publicar = async (id = randomUUID()) => {
      await comoUsuario(db, duena, () => db.query(PUBLICAR, [id, "Busco silla"]));
      return id;
    };
    const lee = async (quien: string | null, id: string) =>
      (await comoUsuario(db, quien, () => db.query(CUANTAS, [id]), quien ? "authenticated" : "anon")).rows.length;

    await check("se aplica, y otra vez encima; solo cambian su regla para agregar y el permiso", async () => {
      assert.doesNotMatch(await leerDelRepo(MIGRACION), /delete|drop|truncate/i);
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.funciones, antes.funciones);
      assert.deepEqual(despues.permisos.filter((linea) => !antes.permisos.includes(linea)),
        ["politica purchase_request_categories.prc_insert INSERT {public} using  check false"]);
      const quitados = antes.permisos.filter((linea) => !despues.permisos.includes(linea));
      assert.equal(quitados.length, 3, quitados.join("\n"));
      for (const rol of ["anon", "authenticated"]) assert.ok(quitados.includes(`tabla public.purchase_request_categories ${rol}:INSERT`), rol);
    });

    await prueba("publicar guarda sus categorias igual, una sola vez, y las lee quien las leia", async () => {
      const id = await publicar();
      await publicar(id);
      for (const quien of [duena, beto, null]) assert.equal(await lee(quien, id), 1, String(quien));
    });

    await prueba("agregar una a mano no se puede, ni a la solicitud propia, ni a la de otra persona, ni sin sesion", async () => {
      const id = await publicar();
      for (const quien of [duena, beto, null]) {
        await comoUsuario(db, quien, () => rechaza(db, AGREGAR, [id, otra], "42501", NO_PUEDE), quien ? "authenticated" : "anon");
      }
      assert.equal(await lee(duena, id), 1);
    });

    await prueba("aunque alguien devuelva el permiso, la regla no deja pasar", async () => {
      const id = await publicar();
      await db.exec("grant insert on public.purchase_request_categories to authenticated");
      await comoUsuario(db, duena, () => rechaza(db, AGREGAR, [id, otra], "42501", /row-level security/));
    });

    await prueba("el servidor agrega como siempre", async () => {
      const id = await publicar();
      await comoUsuario(db, null, () => db.query(AGREGAR, [id, otra]), "service_role");
      assert.equal(await lee(duena, id), 2);
    });

    await check("se niega si hay otra regla para agregar o si la funcion corre con los permisos de quien la llama", async () => {
      await revertir(db, REVERSION);
      const TABLA = "public.purchase_request_categories";
      for (const [cambio, deshacer, dice] of [
        [`create policy otra on ${TABLA} for insert with check (true)`, `drop policy otra on ${TABLA}`, /reglas para agregar/],
        [`create policy otra on ${TABLA} for all using (true)`, `drop policy otra on ${TABLA}`, /reglas para agregar/],
        [`alter function vicino_guard.create_purchase_request_v2${FIRMA} security invoker`,
          `alter function vicino_guard.create_purchase_request_v2${FIRMA} security definer`, /la funcion que las guarda/],
      ] as const) {
        await db.exec(cambio);
        await assert.rejects(aplicar(db, MIGRACION), dice);
        await db.exec(deshacer);
      }
    });

    await check("el regreso deja todo como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      await aplicar(db, MIGRACION);
      const aplicada = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await deshaciendo(db, async () => {
        const id = await publicar();
        await comoUsuario(db, duena, () => db.query(AGREGAR, [id, otra]));
      });
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
