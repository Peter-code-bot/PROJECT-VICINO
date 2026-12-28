// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231002000_fecha_de_publicacion_fotos_y_horas: la fecha de una publicacion la pone la base, las fotos de una
// resena no llevan huecos y get_booked_slots es solo del servidor.
//
// La funcion, su disparador y las dos de citas salen de las migraciones que las crearon.
//
//   pnpm exec tsx scripts/test-fecha-de-publicacion-fotos-y-horas-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261231002000_fecha_de_publicacion_fotos_y_horas";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const HORAS = "public.get_booked_slots(uuid,date)";
const VIEJA = "2020-01-01T00:00:00.000Z";
const FUTURA = "2099-01-01T00:00:00.000Z";

async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = (await leerDelRepo(`supabase/migrations/${archivo}`)).match(patron);
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

async function crearBase(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const citas = "20261222200000_citas_sin_encimarse.sql";
  for (const sql of [
    `alter table public.products_services add column created_at timestamptz default now(),
       add column ventas_count int default 0, add column vistas_count int default 0, add column favoritos_count int default 0;
     alter table public.reviews add column fotos text[] default '{}';
     grant select, insert on public.products_services, public.reviews to authenticated;`,
    await trozo("20260827130000_lo_que_el_cliente_no_deberia_ver_ni_escribir.sql",
      /CREATE OR REPLACE FUNCTION public\.contadores_nacen_en_cero\(\)[\s\S]*?EXECUTE FUNCTION public\.contadores_nacen_en_cero\(\);/),
    await trozo("20260412000001_appointments.sql", /CREATE TABLE IF NOT EXISTS appointments \([\s\S]*?\n\);/),
    await trozo(citas, /CREATE OR REPLACE FUNCTION public\.get_booked_slots\([\s\S]*?TO anon, authenticated, service_role;/),
    await trozo(citas, /CREATE OR REPLACE FUNCTION public\.get_booked_ranges\([\s\S]*?TO authenticated, service_role;/),
    // Una funcion que publica por alguien, como su duena: la fecha sigue siendo de la base.
    `create function public.publicar_por_mi(p_fecha timestamptz) returns timestamptz language sql security definer set search_path = ''
       as $$ insert into public.products_services (creador_id, created_at) values (auth.uid(), p_fecha) returning created_at $$;`,
  ]) await db.exec(sql);
  return db;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBase();
  try {
    const [ana, beto] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    const antes = await estado(db);
    const reglas = async () => (await db.query<{ r: string; valida: boolean }>(
      "select pg_get_constraintdef(oid) as r, convalidated as valida from pg_constraint where conname = 'reviews_fotos_sin_huecos'")).rows;
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    await check("se aplica con una resena vieja que no cumple, y otra vez encima; solo cambian la funcion, la regla y un permiso", async () => {
      await db.query("insert into public.reviews (reviewer_id, reviewed_id, fotos) values ($1, $2, array['', null])", [ana, beto]);
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      assert.equal((await reglas()).length, 1);
      assert.equal((await reglas())[0]?.valida, false);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.permisos, antes.permisos);
      const cambiaron = despues.funciones.filter((f, i) => JSON.stringify(f) !== JSON.stringify(antes.funciones[i]));
      assert.deepEqual(cambiaron.map((f) => f.firma), ["public.contadores_nacen_en_cero()", HORAS]);
      assert.equal(cambiaron[1]?.permisos, "postgres:EXECUTE service_role:EXECUTE");
    });

    // --- Fecha
    const publicar = async (quien: string | null, fecha: string | null, rol?: "service_role") =>
      (await comoUsuario(db, quien, () => db.query<{ f: Date; hoy: boolean; v: number }>(
        `insert into public.products_services (creador_id, created_at, vistas_count) values ($1, $2, 9)
         returning created_at as f, created_at = now() as hoy, vistas_count as v`, [quien ?? ana, fecha]), rol)).rows[0];

    await prueba("quien publica no elige la fecha, tampoco por una funcion que publica por el; los contadores siguen naciendo en cero", async () => {
      for (const fecha of [VIEJA, FUTURA, null]) {
        const fila = await publicar(ana, fecha);
        assert.equal(fila?.hoy, true, String(fecha));
        assert.equal(fila?.v, 0);
      }
      await comoUsuario(db, ana, async () => {
        const { rows } = await db.query<{ hoy: boolean }>("select public.publicar_por_mi($1) = now() as hoy", [FUTURA]);
        assert.equal(rows[0]?.hoy, true);
      });
    });

    await prueba("las semillas y el mantenimiento conservan la que mandan", async () => {
      assert.equal((await publicar(null, VIEJA, "service_role"))?.f.toISOString(), VIEJA);
      const { rows } = await db.query<{ f: Date }>(
        "insert into public.products_services (creador_id, created_at) values ($1, $2) returning created_at as f", [ana, VIEJA]);
      assert.equal(rows[0]?.f.toISOString(), VIEJA);
    });

    // --- Fotos
    const RESENAR = "insert into public.reviews (reviewer_id, reviewed_id, fotos) values ($1, $2, $3::text[])";
    await prueba("una resena se guarda con sus fotos o sin ninguna, y no con huecos", async () => {
      for (const fotos of [null, [], ["https://a/1.jpg"], ["https://a/1.jpg", "https://a/2.jpg"]]) {
        await db.query(RESENAR, [ana, beto, fotos]);
      }
      for (const fotos of [[null], [""], ["https://a/1.jpg", null], ["", "https://a/1.jpg"]]) {
        await rechaza(db, RESENAR, [ana, beto, fotos], "23514", /reviews_fotos_sin_huecos/);
      }
    });

    // --- Horas
    await prueba("las horas ocupadas se preguntan con sesion y por get_booked_ranges; get_booked_slots es del servidor", async () => {
      const producto = (await db.query<{ id: string }>("insert into public.products_services (creador_id) values ($1) returning id", [ana])).rows[0]!.id;
      await db.query(`insert into public.appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
                      values ($1, $2, $3, '2027-01-04', '10:00', '11:00')`, [producto, beto, ana]);
      const [SLOTS, RANGOS] = ["slots", "ranges"].map((n) => `select * from public.get_booked_${n}($1, '2027-01-04')`) as [string, string];
      for (const [quien, rol] of [[null, "anon"], [beto, "authenticated"]] as const) {
        await comoUsuario(db, quien, () => rechaza(db, SLOTS, [producto], "42501", /permission denied for function/), rol);
      }
      assert.equal((await comoUsuario(db, null, () => db.query(SLOTS, [producto]), "service_role")).rows.length, 1);
      assert.equal((await comoUsuario(db, beto, () => db.query(RANGOS, [producto]))).rows.length, 1);
      await comoUsuario(db, null, () => rechaza(db, RANGOS, [producto], "42501", /permission denied for function/), "anon");
    });

    await check("se niega si la funcion no es la revisada, y no deja nada a medias", async () => {
      await revertir(db, REVERSION);
      await db.exec("alter function public.contadores_nacen_en_cero() rename to otra_cosa");
      await assert.rejects(aplicar(db, MIGRACION), /no es la revisada/);
      assert.equal((await reglas()).length, 0);
      await db.exec("alter function public.otra_cosa() rename to contadores_nacen_en_cero");
    });

    await check("el regreso deja todo como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      await aplicar(db, MIGRACION);
      const aplicada = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
        assert.equal((await reglas()).length, 0);
      }
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
      assert.equal((await reglas()).length, 1);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
