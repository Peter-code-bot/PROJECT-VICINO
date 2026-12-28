// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// 20261231004800_visitas_por_canal: el servidor suma una visita y su canal sin guardar quien vino, no cuenta a quien vende, y cada
// quien lee los totales de lo suyo. 20261231004900: increment_product_view queda solo para el servidor.
//
//   pnpm exec tsx scripts/test-visitas-por-canal-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { CANALES } from "../apps/web/lib/publicaciones/enlace-de-canal";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, deshaciendo, estado, rechaza, revertir } from "./lib/pglite-moderacion";

const archivos = (nombre: string) => [`supabase/migrations/${nombre}.sql`, `docs/rollback/${nombre}_rollback.sql`] as const;
const [VISITAS, SIN_VISITAS] = archivos("20261231004800_visitas_por_canal");
const [CERRAR, REABRIR] = archivos("20261231004900_las_visitas_las_cuenta_el_servidor");
const FALTABAN = "supabase/migrations/20261231002300_cuatro_funciones_que_faltaban_escritas.sql";
const DESDE = "2000-01-01";

type MisVisitas = { canales: object; publicaciones: Array<{ id: string; titulo: string; canales: object }> };

async function main() {
  const { check, terminar } = crearMarcador();
  const db: PGlite = await crearBaseModeracion();
  try {
    await db.exec(`alter table public.products_services add column if not exists estatus text default 'disponible',
                     add column if not exists vistas_count int default 0, add column if not exists titulo text;
                   alter table public.profiles add column if not exists created_at timestamptz default now();
                   grant select on public.products_services to authenticated;
                   create table if not exists public.cuentas_internas (user_id uuid primary key);
                   create schema if not exists actividad_panel_privada;
                   create table if not exists actividad_panel_privada.interacciones_exclusiones (usuario_id uuid primary key);`);
    await aplicar(db, FALTABAN);
    const antes = await estado(db);
    const [ana, beto, caro] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
    const nueva = async (dueno: string, titulo: string, estatus = "disponible", oculta = false) => (await db.query<{ id: string }>(
      "insert into public.products_services (creador_id, titulo, estatus, is_hidden) values ($1, $2, $3, $4) returning id",
      [dueno, titulo, estatus, oculta])).rows[0]!.id;
    const pan = await nueva(ana, "Pan");
    const contar = (publicacion: string, visitante: string | null, canal: string | null) =>
      comoUsuario(db, null, async () => (await db.query<{ r: boolean }>(
        "select public.contar_visita($1, $2, $3) as r", [publicacion, visitante, canal])).rows[0]?.r, "service_role");
    const vistas = async (id: string) =>
      (await db.query<{ v: number }>("select vistas_count as v from public.products_services where id = $1", [id])).rows[0]?.v;
    const filas = async () =>
      (await db.query<Record<string, unknown>>("select * from public.visitas_por_canal order by canal")).rows;
    const mias = (quien: string, desde = DESDE) => comoUsuario(db, quien, async () =>
      (await db.query<{ r: MisVisitas }>("select public.mis_visitas_por_canal($1) as r", [desde])).rows[0]!.r);
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    await check("se aplica dos veces y queda igual", async () => {
      await aplicar(db, VISITAS);
      const una = await estado(db);
      await aplicar(db, VISITAS);
      assert.deepEqual(await estado(db), una);
    });

    await prueba("con canal suma la vista y el dia; sin canal, solo la vista", async () => {
      assert.equal(await contar(pan, beto, "instagram"), true);
      assert.equal(await contar(pan, caro, "instagram"), true);
      assert.equal(await contar(pan, null, "impreso"), true);
      assert.equal(await contar(pan, beto, null), true);
      assert.equal(await vistas(pan), 4);
      assert.deepEqual((await filas()).map(({ canal, visitas }) => [canal, visitas]), [["impreso", 1], ["instagram", 2]]);
    });

    await prueba("el canal de una cuenta interna, o de quien se opuso a las estadisticas, no se anota", async () => {
      await db.query("insert into public.cuentas_internas (user_id) values ($1)", [beto]);
      await db.query("insert into actividad_panel_privada.interacciones_exclusiones (usuario_id) values ($1)", [caro]);
      for (const quien of [beto, caro]) assert.equal(await contar(pan, quien, "instagram"), true);
      assert.deepEqual(await filas(), []);
      assert.equal(await vistas(pan), 2);
    });

    await prueba("no guarda nada de quien vino", async () => {
      await contar(pan, beto, "whatsapp");
      const [fila] = await filas();
      assert.deepEqual(Object.keys(fila!).sort(), ["canal", "dia", "publicacion_id", "visitas"]);
      assert.ok(!JSON.stringify(fila).includes(beto));
    });

    await prueba("no cuenta a quien vende, ni en una publicacion en pausa u oculta, ni en una que no existe", async () => {
      const enPausa = await nueva(ana, "Pausa", "pausado");
      const oculta = await nueva(ana, "Oculta", "disponible", true);
      for (const [id, quien] of [[pan, ana], [enPausa, beto], [oculta, beto], [caro, beto]] as const) {
        assert.equal(await contar(id, quien, "instagram"), false);
      }
      assert.deepEqual([await vistas(pan), await vistas(enPausa), await vistas(oculta)], [0, 0, 0]);
      assert.deepEqual(await filas(), []);
    });

    await prueba("entran los canales de «Enlace y QR» y ninguno mas", async () => {
      for (const { id } of CANALES) assert.equal(await contar(pan, beto, id), true, id);
      assert.equal((await filas()).length, CANALES.length);
      await comoUsuario(db, null, () =>
        rechaza(db, "select public.contar_visita($1, null, 'volante de juan')", [pan], "23514", /canal_valido/), "service_role");
    });

    await prueba("cada quien ve lo suyo: totales por canal y sus cinco publicaciones con mas", async () => {
      const otras: string[] = [];
      for (let n = 1; n <= 6; n++) otras.push(await nueva(ana, `Cosa ${n}`));
      for (const [n, id] of otras.entries()) for (let vez = 0; vez <= n; vez++) await contar(id, beto, "whatsapp");
      await contar(otras[5]!, beto, "impreso");
      const quitada = await nueva(ana, "Quitada");
      await contar(quitada, beto, "facebook");
      await db.query("update public.products_services set estatus = 'eliminado' where id = $1", [quitada]);
      await contar(await nueva(beto, "De Beto"), ana, "otro");

      const deAna = await mias(ana);
      assert.deepEqual(deAna.canales, { whatsapp: 21, impreso: 1 });
      assert.deepEqual(deAna.publicaciones.map(({ titulo }) => titulo), ["Cosa 6", "Cosa 5", "Cosa 4", "Cosa 3", "Cosa 2"]);
      assert.deepEqual(deAna.publicaciones[0]?.canales, { whatsapp: 6, impreso: 1 });
      assert.deepEqual((await mias(beto)).canales, { otro: 1 });
      assert.deepEqual(await mias(caro), { canales: {}, publicaciones: [] });
      assert.deepEqual(await mias(ana, "2999-01-01"), { canales: {}, publicaciones: [] });
      // Tambien por la tabla.
      const lee = (quien: string) => comoUsuario(db, quien, async () => (await db.query("select 1 from public.visitas_por_canal")).rows.length);
      assert.deepEqual([await lee(beto), await lee(caro)], [1, 0]);
    });

    await prueba("el dia es el de Puebla", async () => {
      await contar(pan, beto, "instagram");
      const { rows } = await db.query<{ ok: boolean }>(
        "select dia = (now() at time zone 'America/Mexico_City')::date as ok from public.visitas_por_canal");
      assert.deepEqual(rows, [{ ok: true }]);
    });

    await prueba("nadie cuenta ni escribe con su sesion, y sin sesion no se lee nada", async () => {
      for (const [quien, rol] of [[beto, "authenticated"], [null, "anon"]] as const) {
        await comoUsuario(db, quien, async () => {
          await rechaza(db, "select public.contar_visita($1, null, 'instagram')", [pan], "42501", /permission denied for function/);
          await rechaza(db, "insert into public.visitas_por_canal (publicacion_id, dia, canal) values ($1, current_date, 'otro')",
            [pan], "42501", /permission denied/);
          await rechaza(db, "update public.visitas_por_canal set visitas = 9", [], "42501", /permission denied/);
        }, rol);
      }
      await comoUsuario(db, null, async () => {
        await rechaza(db, "select public.mis_visitas_por_canal(current_date)", [], "42501", /permission denied for function/);
        await rechaza(db, "select 1 from public.visitas_por_canal", [], "42501", /permission denied/);
      }, "anon");
    });

    await check("increment_product_view queda solo para el servidor, dos veces, y su regreso la deja como estaba", async () => {
      const conDirecta = await estado(db);
      const directa = (quien: string | null, rol: "anon" | "authenticated") =>
        comoUsuario(db, quien, () => db.query("select public.increment_product_view($1)", [pan]), rol);
      await directa(beto, "authenticated");
      for (let vez = 0; vez < 2; vez++) await aplicar(db, CERRAR);
      await assert.rejects(directa(beto, "authenticated"), /permission denied for function increment_product_view/);
      await assert.rejects(directa(null, "anon"), /permission denied for function increment_product_view/);
      assert.equal(await contar(pan, beto, null), true);
      for (let vez = 0; vez < 2; vez++) await revertir(db, REABRIR);
      await directa(beto, "authenticated");
      await directa(null, "anon");
      assert.deepEqual(await estado(db), conDirecta);
    });

    await check("el regreso deja la base como estaba, dos veces; y sin la primera, la segunda se detiene", async () => {
      for (let vez = 0; vez < 2; vez++) await revertir(db, SIN_VISITAS);
      assert.deepEqual(await estado(db), antes);
      await assert.rejects(aplicar(db, CERRAR), /falta 20261231004800/);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
