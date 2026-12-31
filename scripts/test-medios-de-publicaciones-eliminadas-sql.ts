// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261224000000_medios_de_publicaciones_eliminadas: que la lista de archivos de
// publicaciones eliminadas respeta el plazo y lo que sigue en uso, que la cuenta solo anota su
// renglon, que nada de esto quita un archivo ni cambia una publicacion, y que el guion de
// ensayo de staging lleva el mismo cuerpo y corre entero.
//
// Y 20261231002850_motivos_de_pago_y_disputa_en_los_medios: los dos motivos nuevos, y que lo demas
// de la lista sale igual que antes.
//
// Las tablas son las columnas que la funcion lee, y cada una se comprueba contra
// apps/web/types/database.types.ts, que sale del esquema de produccion. El disparador de
// updated_at es el de su migracion (20261214130000). pg_cron es de mentira.
//
//   pnpm exec tsx scripts/test-medios-de-publicaciones-eliminadas-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261224000000_medios_de_publicaciones_eliminadas";
const MOTIVOS = "20261231002850_motivos_de_pago_y_disputa_en_los_medios";
const ENSAYO = "scripts/staging/ensayar-medios-de-publicaciones-eliminadas.sql";
const TAREA = "vicino-contar-medios-de-eliminadas";
const LISTA = "limpieza_privada.medios_de_publicaciones_eliminadas";
const CUENTA = "limpieza_privada.contar_medios_de_publicaciones_eliminadas";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENDE = id(1);
const COMPRA = id(2);
const OTRA = id(3);
const URL_PUBLICA = "https://proyecto.invalid/storage/v1/object/public/product-media/";

/** Lo que la funcion lee de cada tabla. */
const LEE: Record<string, string[]> = {
  products_services: ["id", "creador_id", "estatus", "updated_at", "is_hidden", "galeria_imagenes", "imagen_principal"],
  sale_confirmations: ["product_id"],
  reports: ["target_type", "target_id", "status"],
  appointments: ["product_id"],
  bookings: ["servicio_id"],
  reviews: ["product_id"],
  chats: ["ultimo_producto_id"],
  messages: ["publicacion_id"],
  request_responses: ["linked_product_id"],
  purchase_requests: ["image_url"],
  profiles: ["id", "foto", "is_hidden"],
  media_assets: ["owner_id", "url_original", "url_optimized", "url_thumbnail"],
};

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const contadores = await leer("supabase/migrations/20261214130000_contadores_no_mueven_updated_at.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA storage; CREATE SCHEMA cron; CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    INSERT INTO supabase_migrations.schema_migrations VALUES ('20261224000000', 'medios_de_publicaciones_eliminadas'), ('1', 'otra');
    CREATE TABLE storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text,
      metadata jsonb, created_at timestamptz DEFAULT now(), UNIQUE (bucket_id, name));
    -- pg_cron de mentira: lo que la migracion y su reversion usan de el.
    CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
    CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job (jobname, schedule, command) VALUES ($1, $2, $3)
      ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command
      RETURNING jobid $$;
    CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM cron.job WHERE jobname = $1;
        IF NOT FOUND THEN RAISE EXCEPTION 'could not find valid entry for job ''%''', $1; END IF;
        RETURN true;
      END $$;
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TYPE public.report_target_type AS ENUM ('listing', 'user', 'message', 'review', 'community_post');
    CREATE TYPE public.report_status AS ENUM ('pending', 'reviewed', 'resolved', 'dismissed');
    CREATE TYPE public.report_reason AS ENUM ('spam', 'child_safety', 'other');
    CREATE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at = NOW(); RETURN NEW; END $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, foto text, is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creador_id uuid NOT NULL, titulo text NOT NULL,
      descripcion text, categoria text, precio numeric, slug text UNIQUE,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false,
      imagen_principal text, galeria_imagenes text[] DEFAULT '{}',
      vistas_count integer DEFAULT 0, ventas_count integer DEFAULT 0, favoritos_count integer DEFAULT 0,
      updated_at timestamptz DEFAULT now());
    CREATE TABLE public.sale_confirmations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid NOT NULL REFERENCES public.products_services(id),
      buyer_id uuid, seller_id uuid, initiated_by uuid, precio_acordado numeric);
    CREATE TABLE public.ordenes_pago (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_confirmation_id uuid UNIQUE REFERENCES public.sale_confirmations(id) ON DELETE SET NULL);
    CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_confirmation_id uuid REFERENCES public.sale_confirmations(id));
    CREATE TABLE public.reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid, target_type public.report_target_type NOT NULL,
      target_id uuid NOT NULL, reason public.report_reason, status public.report_status NOT NULL DEFAULT 'pending');
    CREATE TABLE public.appointments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid);
    CREATE TABLE public.bookings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), servicio_id uuid);
    CREATE TABLE public.reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid);
    CREATE TABLE public.chats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ultimo_producto_id uuid);
    CREATE TABLE public.messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publicacion_id uuid);
    CREATE TABLE public.request_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), linked_product_id uuid);
    CREATE TABLE public.purchase_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), image_url text);
    CREATE TABLE public.media_assets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_type text, owner_id uuid,
      url_original text, url_optimized text, url_thumbnail text);`);
  await db.exec(tramo(contadores, "CREATE OR REPLACE TRIGGER products_updated_at", "EXECUTE FUNCTION public.handle_updated_at();"));
  return db;
}

interface Publicacion {
  n: number;
  /** Rutas dentro de product-media, o URLs completas. */
  galeria: string[];
  estatus?: string;
  /** Hace cuantos dias se toco por ultima vez. */
  dias?: number;
  vende?: string;
  oculta?: boolean;
}
const url = (ruta: string) => (ruta.startsWith("http") ? ruta : URL_PUBLICA + ruta);
/** Un INSERT no pasa por el disparador de updated_at: asi se fecha hacia atras. */
const publicar = (db: PGlite, { n, galeria, estatus = "eliminado", dias = 40, vende = VENDE, oculta = false }: Publicacion) =>
  db.query(
    `INSERT INTO products_services (id, creador_id, titulo, estatus, is_hidden, updated_at, galeria_imagenes, imagen_principal)
     VALUES ($1, $2, $3, $4::listing_status, $5, now() - make_interval(days => $6), $7::text[], $8)`,
    [id(n), vende, `Publicacion ${n}`, estatus, oculta, dias, `{${galeria.map(url).join()}}`, galeria.length ? url(galeria[0]!) : null]);
const subir = (db: PGlite, ruta: string, bytes = 1000) =>
  db.query("INSERT INTO storage.objects (bucket_id, name, owner_id, metadata) VALUES ('product-media', $1, $2, $3)",
    [ruta, ruta.split("/")[0], JSON.stringify({ size: bytes })]);

interface Fila { ruta: string; bytes: string | number | null; vendedor_id: string; publicaciones: string[]; retenido_por: string[] }
const lista = async (db: PGlite, plazo = "") => (await db.query<Fila>(`SELECT * FROM ${LISTA}(${plazo})`)).rows;
/** ruta -> motivos por los que se retiene; [] es candidato. */
const motivos = async (db: PGlite) => Object.fromEntries((await lista(db)).map((f) => [f.ruta, f.retenido_por]));

const FOTO = `${VENDE}/foto.jpg`;
const VIDEO = `${VENDE}/video.mp4`;
const PORTADA = `${VENDE}/video_thumb.jpg`;

/** Cada comprobacion empieza con la base limpia: lo que escribe se deshace. */
async function deshaciendo(db: PGlite, hacer: () => Promise<void>) {
  await db.exec("BEGIN");
  try {
    await hacer();
  } finally {
    await db.exec("ROLLBACK");
  }
}

const huella = async (db: PGlite) =>
  (await db.query<{ h: string }>(
    `SELECT md5(coalesce((SELECT string_agg(p::text, '|' ORDER BY p.id) FROM products_services p), '')
             || coalesce((SELECT string_agg(o::text, '|' ORDER BY o.name) FROM storage.objects o), '')) AS h`)).rows[0]!.h;

const con = (codigo: string, texto?: RegExp) => (error: { code?: string; message?: string }) =>
  error.code === codigo && (!texto || texto.test(error.message ?? ""));

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function motivosDePagoYDisputa(original: string, tipos: string) {
  const migracion = await leer(`supabase/migrations/${MOTIVOS}.sql`);
  const reversion = await leer(`docs/rollback/${MOTIVOS}_rollback.sql`);
  const db = await abrirBase();
  await db.exec(original);
  const viva = async () => (await db.query(
    `SELECT p.prosrc, p.prosecdef, p.provolatile, p.proconfig, p.proacl::text AS permisos, obj_description(p.oid) AS comentario
       FROM pg_proc p WHERE p.oid = '${LISTA}(interval)'::regprocedure`)).rows[0] as Record<string, unknown>;
  const antes = await viva();

  /** Una publicacion vencida por motivo, dos de otra cuenta, una libre y una viva; y lo de otra que no debe retener. */
  const poblar = async () => {
    const casos: [number, string][] = [
      [21, `INSERT INTO sale_confirmations (id, product_id) VALUES ('${id(121)}', '${id(21)}')`],
      [22, `INSERT INTO sale_confirmations (id, product_id) VALUES ('${id(122)}', '${id(22)}'); INSERT INTO ordenes_pago (sale_confirmation_id) VALUES ('${id(122)}'), (NULL)`],
      [23, `INSERT INTO sale_confirmations (id, product_id) VALUES ('${id(123)}', '${id(23)}'); INSERT INTO disputes (sale_confirmation_id) VALUES ('${id(123)}'), ('${id(123)}'), (NULL)`],
      [24, `INSERT INTO reports (target_type, target_id) VALUES ('listing', '${id(24)}')`],
      [25, `INSERT INTO appointments (product_id) VALUES ('${id(25)}'), (NULL)`],
      [26, `INSERT INTO bookings (servicio_id) VALUES ('${id(26)}'), (NULL)`],
      [27, `INSERT INTO reviews (product_id) VALUES ('${id(27)}'), (NULL)`],
      [28, `INSERT INTO chats (ultimo_producto_id) VALUES ('${id(28)}'), (NULL)`],
      [29, `INSERT INTO messages (publicacion_id) VALUES ('${id(29)}'), (NULL)`],
      [30, `INSERT INTO request_responses (linked_product_id) VALUES ('${id(30)}'), (NULL)`],
      [31, `INSERT INTO reports (target_type, target_id, status) VALUES ('review', '${id(31)}', 'pending'), ('user', '${VENDE}', 'resolved')`],
      [32, `INSERT INTO reports (target_type, target_id, status) VALUES ('user', '${OTRA}', 'pending')`],
      [33, `INSERT INTO profiles (id, is_hidden) VALUES ('${COMPRA}', true), ('${VENDE}', false)`],
    ];
    for (const [n, poner] of casos) {
      const vende = n === 32 ? OTRA : n === 33 ? COMPRA : VENDE;
      await publicar(db, { n, galeria: [`${vende}/p${n}.jpg`], vende });
      await subir(db, `${vende}/p${n}.jpg`);
      await db.exec(poner);
    }
    await publicar(db, { n: 34, galeria: [`${VENDE}/viva.jpg`], estatus: "disponible" });
    await subir(db, `${VENDE}/viva.jpg`);
  };
  const deCada = async () => Object.fromEntries((await lista(db)).map((f) => [Number(/p(\d+)\.jpg$/.exec(f.ruta)?.[1]), f.retenido_por]));

  await check("motivos: no lleva ninguna de las palabras que necesitan a su dueno en pantalla, y lee columnas que existen", async () => {
    assert.doesNotMatch(migracion, /delete|drop|truncate/i);
    for (const tabla of ["ordenes_pago", "disputes"]) {
      assert.match(tipos, new RegExp(`^      ${tabla}: \\{\\n        Row: \\{\\n[^}]*sale_confirmation_id: `, "m"), tabla);
    }
  });

  await check("motivos: un pago y una disputa salen con los suyos; lo demas, igual que antes", async () => {
    await deshaciendo(db, async () => {
      await poblar();
      const previa = await deCada();
      assert.deepEqual(previa, {
        21: ["venta"], 22: ["venta"], 23: ["venta"], 24: ["reporte"], 25: ["cita"], 26: ["cita"], 27: ["resena"], 28: ["chat"],
        29: ["chat"], 30: ["oferta"], 31: [], 32: ["reporte"], 33: ["reporte"],
      });
      await db.exec(migracion);
      assert.deepEqual(await deCada(), { ...previa, 22: ["pago", "venta"], 23: ["disputa", "venta"] });
      const { rows: [{ conteo }] } = await db.query<{ conteo: { candidatos: number; retenidos: object } }>(`SELECT ${CUENTA}() AS conteo`);
      assert.deepEqual([conteo.candidatos, conteo.retenidos],
        [1, { venta: 3, pago: 1, disputa: 1, reporte: 3, cita: 2, resena: 1, chat: 2, oferta: 1 }]);
    });
  });

  await check("motivos: se aplica dos veces y conserva permisos, comentario y que solo lee; la reversion la deja como estaba", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
    const { prosrc, ...resto } = await viva();
    const { prosrc: cuerpoDeAntes, ...restoDeAntes } = antes;
    assert.notEqual(prosrc, cuerpoDeAntes);
    assert.deepEqual(resto, restoDeAntes);
    await assert.rejects(lista(db, "interval '29 days'"), con("22023"));
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261231002850', 'motivos')");
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await viva(), antes);
    assert.deepEqual((await db.query("SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261231002850'")).rows, []);
  });

  await check("motivos: si la funcion viva es otra, ni la migracion ni la reversion la tocan", async () => {
    await db.exec(`CREATE OR REPLACE FUNCTION ${LISTA}(p_plazo interval DEFAULT interval '30 days')
      RETURNS TABLE (ruta text, bytes bigint, vendedor_id uuid, publicaciones uuid[], eliminada_desde timestamptz, retenido_por text[])
      LANGUAGE plpgsql STABLE SET search_path = '' AS $$ BEGIN RETURN; END $$`);
    const otra = await viva();
    await assert.rejects(db.exec(migracion), /no es el revisado/);
    await assert.rejects(db.exec(reversion), /no es el revisado/);
    await db.exec("ROLLBACK");
    assert.deepEqual(await viva(), otra);
  });
  await db.close();
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const ensayo = await leer(ENSAYO);
  const tipos = await leer("apps/web/types/database.types.ts");

  await check("las columnas que lee existen en el esquema de produccion", async () => {
    for (const [tabla, columnas] of Object.entries(LEE)) {
      const fila = tipos.match(new RegExp(`^      ${tabla}: \\{\\n        Row: \\{\\n([\\s\\S]*?)\\n        \\}`, "m"))?.[1];
      assert.ok(fila, `database.types.ts no tiene la tabla ${tabla}`);
      for (const columna of columnas) {
        assert.match(fila, new RegExp(`^          ${columna}\\??: `, "m"), `${tabla}.${columna}`);
        assert.ok(migracion.includes(columna), `la migracion ya no lee ${tabla}.${columna}`);
      }
      assert.ok(migracion.includes(`public.${tabla} `), `la migracion ya no lee public.${tabla}`);
    }
  });

  const db = await abrirBase();

  await check("se aplica tal como esta escrita, y otra vez sobre si misma", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
    assert.deepEqual(await lista(db), []);
  });

  await check("eliminada hace mas de 30 dias y sin nada: su foto, su video y la portada del video son candidatos", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO, VIDEO] });
      await subir(db, FOTO, 1000);
      await subir(db, VIDEO, 5000);
      await subir(db, PORTADA, 300);
      assert.deepEqual((await lista(db)).map(({ ruta, bytes, vendedor_id, publicaciones, retenido_por }) =>
        ({ ruta, bytes: Number(bytes), vendedor_id, publicaciones, retenido_por })), [
        { ruta: FOTO, bytes: 1000, vendedor_id: VENDE, publicaciones: [id(11)], retenido_por: [] },
        { ruta: VIDEO, bytes: 5000, vendedor_id: VENDE, publicaciones: [id(11)], retenido_por: [] },
        { ruta: PORTADA, bytes: 300, vendedor_id: VENDE, publicaciones: [id(11)], retenido_por: [] },
      ]);
    });
  });

  await check("antes del plazo no sale, ni una que no esta eliminada", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO], dias: 29 });
      await publicar(db, { n: 12, galeria: [VIDEO], estatus: "pausado" });
      await publicar(db, { n: 13, galeria: [`${VENDE}/c.jpg`], estatus: "disponible" });
      for (const ruta of [FOTO, VIDEO, PORTADA, `${VENDE}/c.jpg`]) await subir(db, ruta);
      assert.deepEqual(await lista(db), []);
      // Con 31 dias ya sale.
      await db.exec(`UPDATE products_services SET updated_at = now() WHERE false`);
      await publicar(db, { n: 14, galeria: [`${VENDE}/d.jpg`], dias: 31 });
      await subir(db, `${VENDE}/d.jpg`);
      assert.deepEqual(await motivos(db), { [`${VENDE}/d.jpg`]: [] });
    });
  });

  await check("el plazo corre desde que se elimino, no desde que se publico; los contadores no lo reinician", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO], estatus: "disponible", dias: 90 });
      await subir(db, FOTO);
      // Como deleteProduct: el disparador de la tabla pone updated_at en ahora.
      await db.query("UPDATE products_services SET estatus = 'eliminado' WHERE id = $1", [id(11)]);
      assert.deepEqual(await lista(db), []);
      await publicar(db, { n: 12, galeria: [VIDEO] });
      await subir(db, VIDEO);
      await db.query("UPDATE products_services SET vistas_count = vistas_count + 1 WHERE id = $1", [id(12)]);
      assert.deepEqual(await motivos(db), { [VIDEO]: [] });
      // Volver a eliminarla (deleteProduct no mira el estado) la saca: se espera de mas, no de menos.
      await db.query("UPDATE products_services SET estatus = 'eliminado' WHERE id = $1", [id(12)]);
      assert.deepEqual(await lista(db), []);
    });
  });

  await check("una venta, un reporte, una cita, una resena, un chat o una oferta la retienen", async () => {
    const casos: [string, string][] = [
      ["venta", `INSERT INTO sale_confirmations (product_id, buyer_id, seller_id) VALUES ('${id(11)}', '${COMPRA}', '${VENDE}')`],
      ["reporte", `INSERT INTO reports (reporter_id, target_type, target_id, status) VALUES ('${COMPRA}', 'listing', '${id(11)}', 'dismissed')`],
      ["reporte", `UPDATE products_services SET is_hidden = true, updated_at = updated_at WHERE id = '${id(11)}'`],
      ["reporte", `INSERT INTO reports (reporter_id, target_type, target_id, status) VALUES ('${COMPRA}', 'user', '${VENDE}', 'reviewed')`],
      ["reporte", `INSERT INTO profiles (id, is_hidden) VALUES ('${VENDE}', true)`],
      ["cita", `INSERT INTO appointments (product_id) VALUES ('${id(11)}')`],
      ["cita", `INSERT INTO bookings (servicio_id) VALUES ('${id(11)}')`],
      ["resena", `INSERT INTO reviews (product_id) VALUES ('${id(11)}')`],
      ["chat", `INSERT INTO chats (ultimo_producto_id) VALUES ('${id(11)}')`],
      ["chat", `INSERT INTO messages (publicacion_id) VALUES ('${id(11)}')`],
      ["oferta", `INSERT INTO request_responses (linked_product_id) VALUES ('${id(11)}')`],
    ];
    for (const [motivo, poner] of casos) {
      await deshaciendo(db, async () => {
        await publicar(db, { n: 11, galeria: [FOTO, VIDEO] });
        await publicar(db, { n: 12, galeria: [`${VENDE}/libre.jpg`] });
        for (const ruta of [FOTO, VIDEO, PORTADA, `${VENDE}/libre.jpg`]) await subir(db, ruta);
        // Fechada hacia atras otra vez: el UPDATE de is_hidden pasa por el disparador.
        await db.exec("SET LOCAL session_replication_role = replica");
        await db.exec(poner);
        await db.exec("SET LOCAL session_replication_role = origin");
        const de11 = motivo === "reporte" && /'user'|INTO profiles/.test(poner) ? [motivo] : [];
        assert.deepEqual(await motivos(db), {
          [FOTO]: [motivo], [VIDEO]: [motivo], [PORTADA]: [motivo],
          // La otra publicacion de la misma cuenta solo se retiene si lo reportado u oculto es la cuenta.
          [`${VENDE}/libre.jpg`]: de11,
        }, poner);
      });
    }
  });

  await check("lo de otra publicacion, otra cuenta u otro contenido no retiene", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO] });
      await publicar(db, { n: 12, galeria: [`${VENDE}/otra.jpg`], estatus: "disponible" });
      await subir(db, FOTO);
      await db.exec(`
        INSERT INTO sale_confirmations (product_id) VALUES ('${id(12)}');
        INSERT INTO reports (target_type, target_id) VALUES ('listing', '${id(12)}'), ('review', '${id(11)}'), ('user', '${OTRA}'), ('message', '${VENDE}');
        INSERT INTO reports (target_type, target_id, status) VALUES ('user', '${VENDE}', 'resolved'), ('user', '${VENDE}', 'dismissed');
        INSERT INTO appointments (product_id) VALUES ('${id(12)}'), (NULL);
        INSERT INTO bookings (servicio_id) VALUES (NULL);
        INSERT INTO reviews (product_id) VALUES ('${id(12)}'), (NULL);
        INSERT INTO chats (ultimo_producto_id) VALUES ('${id(12)}'), (NULL);
        INSERT INTO messages (publicacion_id) VALUES ('${id(12)}'), (NULL);
        INSERT INTO request_responses (linked_product_id) VALUES ('${id(12)}'), (NULL);
        INSERT INTO profiles (id, is_hidden) VALUES ('${VENDE}', false), ('${OTRA}', true);`);
      assert.deepEqual(await motivos(db), { [FOTO]: [] });
    });
  });

  await check("el mismo archivo en otra publicacion que no ha vencido lo retiene, tambien la portada de su video", async () => {
    for (const otra of [{ estatus: "disponible" }, { estatus: "pausado" }, { estatus: "eliminado", dias: 10 }]) {
      await deshaciendo(db, async () => {
        await publicar(db, { n: 11, galeria: [FOTO, VIDEO] });
        // La otra lo nombra con otro dominio y con ?version: es el mismo archivo.
        await publicar(db, { n: 12, galeria: [`https://otro.invalid/storage/v1/render/image/public/product-media/${VIDEO}?width=200`], ...otra });
        for (const ruta of [FOTO, VIDEO, PORTADA]) await subir(db, ruta);
        assert.deepEqual(await motivos(db), { [FOTO]: [], [VIDEO]: ["otra_publicacion"], [PORTADA]: ["otra_publicacion"] }, otra.estatus);
      });
    }
    // Solo como imagen principal tambien cuenta.
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO] });
      await db.query("INSERT INTO products_services (id, creador_id, titulo, imagen_principal) VALUES ($1, $2, 'Viva', $3)", [id(12), VENDE, url(FOTO)]);
      await subir(db, FOTO);
      assert.deepEqual(await motivos(db), { [FOTO]: ["otra_publicacion"] });
    });
  });

  await check("compartido entre dos vencidas: libre si las dos lo estan, retenido si una tiene venta", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO], dias: 40 });
      await publicar(db, { n: 12, galeria: [FOTO], dias: 50 });
      await subir(db, FOTO);
      const [fila] = await lista(db);
      assert.deepEqual([fila?.publicaciones, fila?.retenido_por], [[id(11), id(12)], []]);
      await db.exec(`INSERT INTO sale_confirmations (product_id) VALUES ('${id(12)}')`);
      assert.deepEqual(await motivos(db), { [FOTO]: ["venta"] });
    });
  });

  await check("una solicitud, la foto de un perfil o media_assets de otro dueno lo retienen", async () => {
    const casos = [
      `INSERT INTO purchase_requests (image_url) VALUES ('${url(FOTO)}')`,
      `INSERT INTO profiles (id, foto) VALUES ('${VENDE}', '${url(FOTO)}')`,
      `INSERT INTO media_assets (owner_type, owner_id, url_original) VALUES ('producto', '${id(99)}', '${url(FOTO)}')`,
      `INSERT INTO media_assets (owner_type, owner_id, url_thumbnail) VALUES ('profile', '${VENDE}', '${url(FOTO)}')`,
    ];
    for (const poner of casos) {
      await deshaciendo(db, async () => {
        await publicar(db, { n: 11, galeria: [FOTO, `${VENDE}/b.jpg`] });
        await subir(db, FOTO);
        await subir(db, `${VENDE}/b.jpg`);
        await db.exec(poner);
        assert.deepEqual(await motivos(db), { [`${VENDE}/b.jpg`]: [], [FOTO]: ["otra_referencia"] }, poner);
      });
    }
    // El espejo en media_assets de la propia publicacion vencida no la retiene.
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO] });
      await subir(db, FOTO);
      await db.exec(`INSERT INTO media_assets (owner_type, owner_id, url_original) VALUES ('producto', '${id(11)}', '${url(FOTO)}')`);
      assert.deepEqual(await motivos(db), { [FOTO]: [] });
    });
  });

  await check("fuera de la carpeta de quien vendia nunca es candidato", async () => {
    const ajenas = [`${OTRA}/foto.jpg`, "temp/foto.jpg", `${VENDE}/processed/x.mp4`, `${VENDE}/solicitudes-${id(7)}.jpg`, `${VENDE}/sub/foto.jpg`];
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [...ajenas, FOTO] });
      for (const ruta of [...ajenas, FOTO, `${VENDE}/processed/x_thumb.jpg`]) await subir(db, ruta);
      assert.deepEqual(await motivos(db), {
        ...Object.fromEntries([...ajenas, `${VENDE}/processed/x_thumb.jpg`].map((ruta) => [ruta, ["ruta_ajena"]])),
        [FOTO]: [],
      });
    });
    // El archivo de una cuenta que otra metio en su galeria: tampoco, aunque su duena lo tenga libre.
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO] });
      await publicar(db, { n: 12, galeria: [FOTO], vende: OTRA });
      await subir(db, FOTO);
      assert.deepEqual(await motivos(db), { [FOTO]: ["ruta_ajena"] });
    });
  });

  await check("solo sale lo que esta en product-media", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO, "https://fotos.invalid/externa.jpg", `${VENDE}/ya-no-esta.jpg`, `${VENDE}/sin tamano.jpg`] });
      await subir(db, FOTO);
      await db.exec(`
        -- Con el mismo nombre en otro bucket, o en este sin que nadie lo nombre: no es de la lista.
        INSERT INTO storage.objects (bucket_id, name) VALUES ('chat-media', '${VENDE}/ya-no-esta.jpg'), ('product-media', '${VENDE}/de-nadie.jpg');
        INSERT INTO products_services (id, creador_id, titulo, estatus, updated_at, galeria_imagenes)
          VALUES ('${id(12)}', '${VENDE}', 'Sin fotos', 'eliminado', now() - interval '40 days', NULL)`);
      assert.deepEqual(await motivos(db), { [FOTO]: [] });
    });
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO] });
      await db.exec(`INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ('product-media', '${FOTO}', '{"size":"mucho"}')`);
      assert.deepEqual((await lista(db)).map(({ ruta, bytes }) => [ruta, bytes]), [[FOTO, null]]);
    });
  });

  await check("el plazo no baja de 30 dias", async () => {
    await assert.rejects(lista(db, "interval '29 days 23 hours'"), con("22023", /30 dias/));
    await assert.rejects(lista(db, "interval '0'"), con("22023"));
    await assert.rejects(lista(db, "NULL"), con("22023"));
    assert.deepEqual(await lista(db, "interval '30 days'"), []);
    assert.deepEqual(await lista(db, "interval '1 year'"), []);
  });

  await check("la cuenta anota un renglon con lo que hay, y no toca ni un archivo ni una publicacion", async () => {
    await deshaciendo(db, async () => {
      await publicar(db, { n: 11, galeria: [FOTO, VIDEO] });
      await publicar(db, { n: 12, galeria: [`${VENDE}/b.jpg`] });
      await publicar(db, { n: 13, galeria: [`${VENDE}/c.jpg`, `${OTRA}/d.jpg`] });
      await publicar(db, { n: 14, galeria: [`${VENDE}/e.jpg`], dias: 3 });
      await subir(db, FOTO, 1000);
      await subir(db, VIDEO, 5000);
      await subir(db, PORTADA, 300);
      await subir(db, `${VENDE}/b.jpg`, 70);
      await subir(db, `${VENDE}/c.jpg`, 80);
      await subir(db, `${OTRA}/d.jpg`, 90);
      await subir(db, `${VENDE}/e.jpg`, 100);
      await db.exec(`
        INSERT INTO sale_confirmations (product_id) VALUES ('${id(12)}'), ('${id(13)}');
        INSERT INTO reviews (product_id) VALUES ('${id(13)}')`);
      const antes = await huella(db);
      const { rows: [{ conteo }] } = await db.query<{ conteo: Record<string, unknown> }>(`SELECT ${CUENTA}() AS conteo`);
      const esperado = {
        plazo: "30 days", publicaciones: 3, archivos: 6, bytes: 6540, candidatos: 3, bytes_candidatos: 6300,
        retenidos: { venta: 3, resena: 2, ruta_ajena: 1 },
      };
      const { id: renglon, contado_en, ...resto } = conteo;
      assert.deepEqual(resto, esperado);
      assert.ok(typeof renglon === "number" && typeof contado_en === "string");
      await db.exec(`SELECT ${CUENTA}()`);
      const { rows } = await db.query<Record<string, unknown>>(
        "SELECT plazo::text, publicaciones, archivos, bytes::integer, candidatos, bytes_candidatos::integer, retenidos FROM limpieza_privada.conteos_de_medios ORDER BY id");
      assert.deepEqual(rows, [esperado, esperado]);
      assert.equal(await huella(db), antes);
    });
    // Sin nada que contar tambien deja su renglon, en ceros.
    await deshaciendo(db, async () => {
      const { rows: [{ conteo }] } = await db.query<{ conteo: Record<string, unknown> }>(`SELECT ${CUENTA}() AS conteo`);
      assert.deepEqual([conteo.archivos, conteo.candidatos, conteo.bytes, conteo.retenidos], [0, 0, 0, {}]);
    });
  });

  await check("nadie de la app llega: ni al esquema, ni al registro, ni a las funciones", async () => {
    for (const rol of ["anon", "authenticated", "service_role"]) {
      await db.exec(`SET ROLE ${rol}`);
      try {
        await assert.rejects(lista(db), con("42501", /schema limpieza_privada/), rol);
        await assert.rejects(db.query(`SELECT ${CUENTA}()`), con("42501"), rol);
        await assert.rejects(db.query("SELECT * FROM limpieza_privada.conteos_de_medios"), con("42501"), rol);
      } finally {
        await db.exec("RESET ROLE");
      }
    }
    // Y si un dia alguien diera los permisos, tampoco: con RLS de por medio la lista saldria de mas.
    await deshaciendo(db, async () => {
      await db.exec(`
        GRANT USAGE ON SCHEMA limpieza_privada TO authenticated;
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA limpieza_privada TO authenticated;
        GRANT ALL ON ALL TABLES IN SCHEMA limpieza_privada TO authenticated;
        SET LOCAL ROLE authenticated`);
      await assert.rejects(lista(db), con("42501", /lee todas las filas/));
      await db.exec("ROLLBACK; BEGIN");
    });
    const { rows } = await db.query<{ privilegios: string | null; rls: boolean }>(
      `SELECT (SELECT string_agg(grantee || ' ' || privilege_type, ', ') FROM information_schema.role_table_grants
                WHERE table_schema = 'limpieza_privada' AND grantee IN ('anon', 'authenticated', 'service_role', 'PUBLIC')) AS privilegios,
              (SELECT relrowsecurity FROM pg_class WHERE oid = 'limpieza_privada.conteos_de_medios'::regclass) AS rls`);
    assert.deepEqual(rows, [{ privilegios: null, rls: true }]);
  });

  await check("ninguna de las dos funciones puede quitar ni cambiar nada", async () => {
    const { rows } = await db.query<{ nombre: string; volatil: string; definer: boolean; ruta: string[]; cuerpo: string }>(
      `SELECT p.proname AS nombre, p.provolatile AS volatil, p.prosecdef AS definer, p.proconfig AS ruta, p.prosrc AS cuerpo
         FROM pg_proc p WHERE p.pronamespace = 'limpieza_privada'::regnamespace ORDER BY p.proname`);
    assert.deepEqual(rows.map(({ nombre, volatil, definer, ruta }) => ({ nombre, volatil, definer, ruta })), [
      { nombre: "contar_medios_de_publicaciones_eliminadas", volatil: "v", definer: false, ruta: ['search_path=""'] },
      // STABLE: el motor rechaza cualquier escritura dentro.
      { nombre: "medios_de_publicaciones_eliminadas", volatil: "s", definer: false, ruta: ['search_path=""'] },
    ]);
    for (const { nombre, cuerpo } of rows) {
      assert.doesNotMatch(cuerpo, /\b(delete|update|truncate|drop|alter|http_post|http_delete)\b/i, nombre);
    }
    const [cuenta] = rows;
    assert.deepEqual(cuenta?.cuerpo.match(/\binsert\s+into\s+\S+/gi), ["INSERT INTO limpieza_privada.conteos_de_medios"]);
    // Y el motor lo cumple: la misma lista con una escritura dentro no corre.
    await deshaciendo(db, async () => {
      const [fn] = migracion.match(/CREATE OR REPLACE FUNCTION limpieza_privada\.medios_de_publicaciones_eliminadas[\s\S]*?\n\$fn\$;/) ?? [];
      assert.ok(fn);
      await db.exec(fn.replace("  RETURN QUERY\n", "  DELETE FROM storage.objects;\n  RETURN QUERY\n"));
      await assert.rejects(lista(db), con("0A000", /DELETE is not allowed in a non-volatile function/));
      await db.exec("ROLLBACK; BEGIN");
    });
    // La propia migracion se niega si alguna de las dos trae una escritura de mas.
    await deshaciendo(db, async () => {
      await assert.rejects(
        db.exec(migracion.replace("  RETURNING * INTO v_conteo;", "  RETURNING * INTO v_conteo;\n  DELETE FROM storage.objects WHERE false;")),
        /no son las que se esperaban/);
      await db.exec("ROLLBACK; BEGIN");
    });
  });

  await check("la tarea queda programada una sola vez, y solo cuenta", async () => {
    assert.deepEqual((await db.query("SELECT jobname, schedule, command FROM cron.job")).rows, [
      { jobname: TAREA, schedule: "53 10 * * *", command: `SELECT ${CUENTA}()` },
    ]);
    assert.equal(migracion.match(/cron\.schedule\(/g)?.length, 2, "un solo cron.schedule, ademas de la comprobacion de que existe");
    // Correr la tarea es llamar a la cuenta.
    await deshaciendo(db, async () => {
      const { rows: [{ command }] } = await db.query<{ command: string }>("SELECT command FROM cron.job");
      await db.exec(command);
      assert.equal((await db.query("SELECT 1 FROM limpieza_privada.conteos_de_medios")).rows.length, 1);
    });
    // Sin pg_cron tambien se aplica: no programa nada.
    const sinCron = await abrirBase();
    await sinCron.exec("DROP SCHEMA cron CASCADE");
    await sinCron.exec(migracion);
    assert.deepEqual(await lista(sinCron), []);
    await sinCron.exec(reversion);
    await sinCron.close();
  });

  await check("la reversion apaga la tarea y quita todo lo suyo, sin tocar publicaciones ni archivos", async () => {
    await publicar(db, { n: 11, galeria: [FOTO] });
    await subir(db, FOTO);
    await db.exec(`SELECT ${CUENTA}()`);
    const antes = await huella(db);
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual((await db.query("SELECT 1 FROM pg_namespace WHERE nspname = 'limpieza_privada'")).rows, []);
    assert.deepEqual((await db.query("SELECT 1 FROM cron.job")).rows, []);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
    assert.equal(await huella(db), antes);
    await db.exec(migracion);
    assert.deepEqual(await motivos(db), { [FOTO]: [] });
    await db.exec(`DELETE FROM storage.objects; DELETE FROM products_services`);
  });

  await check("el guion de ensayo lleva el cuerpo exacto de la migracion", async () => {
    const cuerpo = migracion.slice(migracion.indexOf("SET LOCAL lock_timeout"));
    const [, embebido] = ensayo.match(/-- >>> cuerpo de 20261224000000\n([\s\S]*?)-- <<< cuerpo de 20261224000000\n/) ?? [];
    assert.equal(embebido, cuerpo);
    assert.match(ensayo, /\nBEGIN;\n/);
    assert.match(ensayo, /\nROLLBACK;\n$/);
    assert.doesNotMatch(ensayo, /^\s*COMMIT\s*;/m);
  });

  /** Corre el guion y devuelve su ultima fila. Siempre deshace, como el guion. */
  const ensayar = async (base: PGlite, guion = ensayo) => {
    try {
      const resultados = await base.exec(guion);
      return resultados.findLast((r) => r.fields.some(({ name }) => name === "resultado"))?.rows[0] as
        { resultado: string; staging_sin_el_ensayo: Record<string, number> } | undefined;
    } finally {
      await base.exec("ROLLBACK");
    }
  };

  await check("el guion de ensayo corre entero en una base sin la migracion, y no deja nada", async () => {
    const staging = await abrirBase();
    const fila = await ensayar(staging);
    assert.match(fila?.resultado ?? "", /^PASS medios de publicaciones eliminadas: 3 candidatos \(6300 bytes\)/);
    assert.deepEqual(fila?.staging_sin_el_ensayo, { archivos: 0, candidatos: 0, bytes_candidatos: 0, publicaciones: 0, renglones: 0 });
    const { rows } = await staging.query(
      `SELECT (SELECT count(*)::integer FROM products_services) AS publicaciones, (SELECT count(*)::integer FROM storage.objects) AS archivos,
              (SELECT count(*)::integer FROM cron.job) AS tareas, (SELECT count(*)::integer FROM sale_confirmations) AS ventas,
              (SELECT count(*)::integer FROM reports) AS reportes, to_regnamespace('limpieza_privada') IS NULL AS sin_esquema`);
    assert.deepEqual(rows, [{ publicaciones: 0, archivos: 0, tareas: 0, ventas: 0, reportes: 0, sin_esquema: true }]);
    await staging.close();
  });

  await check("con la migracion ya aplicada y datos propios, el ensayo compara por diferencia y los deja como estaban", async () => {
    await publicar(db, { n: 11, galeria: [FOTO, `${VENDE}/b.jpg`] });
    await publicar(db, { n: 12, galeria: [`${VENDE}/c.jpg`], estatus: "disponible" });
    await subir(db, FOTO, 10);
    await subir(db, `${VENDE}/b.jpg`, 20);
    await db.exec(`INSERT INTO reviews (product_id) VALUES ('${id(11)}'); SELECT ${CUENTA}()`);
    const antes = await huella(db);
    const fila = await ensayar(db);
    assert.match(fila?.resultado ?? "", /^PASS /);
    assert.deepEqual(fila?.staging_sin_el_ensayo, { archivos: 2, candidatos: 0, bytes_candidatos: 0, publicaciones: 1, renglones: 1 });
    assert.equal(await huella(db), antes);
    assert.equal((await db.query("SELECT 1 FROM limpieza_privada.conteos_de_medios")).rows.length, 1);
    assert.equal((await db.query("SELECT 1 FROM cron.job")).rows.length, 1);
  });

  await check("el ensayo se pone en rojo si la lista deja de respetar algo", async () => {
    const sabotajes: [string, string, RegExp][] = [
      ["SELECT r.archivo, 'otra_publicacion' FROM rutas r WHERE NOT r.vencida", "SELECT r.archivo, 'otra_publicacion' FROM rutas r WHERE false", /la lista no es la esperada: falta \S+ensayo-d1\.jpg 1300 \{otra_publicacion\}/],
      ["THEN 'venta' END", "THEN NULL END", /la lista no es la esperada: falta \S+ensayo-b1\.jpg 1100 \{venta\}/],
      ["p.updated_at < now() - p_plazo", "p.updated_at < now()", /la lista no es la esperada: \S*.*sobra \S+ensayo-e1\.jpg/],
      ["WHERE a.en_su_carpeta IS NOT TRUE", "WHERE false", /falta \S+ensayo-f1\.jpg 1500 \{ruta_ajena\}/],
      ["  RETURN to_jsonb(v_conteo);", "  PERFORM set_config('session_replication_role', 'replica', true);\n  EXECUTE 'DEL' || 'ETE FROM storage.objects WHERE name LIKE ''%ensayo-a1.jpg''';\n  RETURN to_jsonb(v_conteo);", /contar cambio o quito algo: archivo \S+ensayo-a1\.jpg/],
    ];
    for (const [pieza, sin, mensaje] of sabotajes) {
      assert.ok(ensayo.includes(pieza), pieza);
      const staging = await abrirBase();
      await assert.rejects(ensayar(staging, ensayo.replace(pieza, sin)), (error: Error) => /^ENSAYO: /.test(error.message) && mensaje.test(error.message), pieza);
      await staging.close();
    }
  });

  await db.close();
  await motivosDePagoYDisputa(migracion, tipos);
  console.log(`\n${checks} comprobaciones de ${NOMBRE} y ${MOTIVOS} en verde.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
