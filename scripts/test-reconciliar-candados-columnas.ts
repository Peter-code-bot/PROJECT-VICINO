// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261206233711_reconciliar_candados_de_columnas (rescate de #32):
// el repo declara, columna por columna, tres privilegios que produccion ya
// tiene asi desde hace meses (aplicados fuera de las migraciones) y que una
// base armada desde el repo tenia de tabla entera, porque los permisos por
// defecto de Supabase dan ALL sobre public a anon y authenticated:
//   - SELECT de profiles para anon y authenticated (sin email, telefono, rfc,
//     ubicacion_lat, ubicacion_lng ni fcm_token);
//   - UPDATE de products_services para authenticated (sin creador_id ni los
//     contadores);
//   - UPDATE de reviews para authenticated (solo la respuesta del vendedor).
//
// Dos escenarios: la base del repo (la migracion cierra) y produccion, con
// las listas leidas de produccion el 6-dic-2026 (solo lectura), donde la
// migracion no debe cambiar ni una entrada de ACL.
//
// products_services.estado existe en produccion pero ninguna migracion del
// repo la crea: la base del repo no la tiene, y la migracion no puede romper
// por eso.
//
//   pnpm exec tsx scripts/test-reconciliar-candados-columnas.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const ARCHIVO = "supabase/migrations/20261206233711_reconciliar_candados_de_columnas.sql";

// Columnas de cada tabla (apps/web/types/database.types.ts).
const PROFILES = [
  "alta_vendedor_paso", "average_rating", "average_rating_as_buyer", "average_rating_as_seller", "bio",
  "categoria_negocio", "created_at", "descripcion_negocio", "display_name", "email", "es_vendedor",
  "facebook_messenger", "facebook_ruta", "fcm_token", "foto", "google_maps_url", "google_resenas_url",
  "has_seen_onboarding", "id", "instagram_usuario", "intereses", "is_hidden", "is_verified", "last_seen_at",
  "linkedin_ruta", "metodos_pago_aceptados", "nombre", "nombre_negocio", "notification_preferences",
  "onboarding_camino", "onboarding_paso", "onboarding_revision", "pinterest_usuario", "reviews_count",
  "reviews_count_as_buyer", "reviews_count_as_seller", "rfc", "seller_type", "seller_visibility_confirmed_at",
  "seller_visibility_version", "telefono", "telegram_usuario", "threads_usuario", "tiktok_usuario",
  "total_sales", "trust_level", "trust_points", "ubicacion", "ubicacion_lat", "ubicacion_lng", "updated_at",
  "user_id", "username", "verified_at", "whatsapp_numero", "x_usuario", "youtube_ruta",
];
const PRODUCTS = [
  "allow_appointments", "appointment_duration_minutes", "appointment_end_time", "appointment_start_time",
  "categoria", "categoria_id", "color", "creador_id", "created_at", "delivery_radius_km", "descripcion",
  "descripcion_en", "estado", "estatus", "favoritos_count", "galeria_imagenes", "gallery_layout",
  "gallery_sizes", "id", "imagen_principal", "is_hidden", "modo_precio", "precio", "precio_negociable",
  "search_vector", "slug", "sort_order", "tipo", "tipo_entrega", "titulo", "titulo_en", "ubicacion",
  "ubicacion_geo", "ubicacion_mapa", "ubicacion_publica", "updated_at", "ventas_count", "vistas_count",
];
const REVIEWS = [
  "anonymized_at", "comentario", "created_at", "fotos", "id", "is_hidden", "motivo_reporte", "origen",
  "product_id", "rating", "reportada", "respuesta", "respuesta_fecha", "review_type", "reviewed_id",
  "reviewer_id", "sale_confirmation_id", "updated_at", "visible",
];

// Lo que produccion concede (leido el 6-dic-2026).
const PROFILES_ANON_SELECT = PROFILES.filter((c) => ![
  "alta_vendedor_paso", "email", "fcm_token", "has_seen_onboarding", "intereses", "notification_preferences",
  "onboarding_camino", "onboarding_paso", "onboarding_revision", "rfc", "seller_visibility_confirmed_at",
  "seller_visibility_version", "telefono", "ubicacion_lat", "ubicacion_lng",
].includes(c));
const PROFILES_AUTH_SELECT = PROFILES.filter((c) => ![
  "email", "fcm_token", "rfc", "seller_visibility_confirmed_at", "seller_visibility_version", "telefono",
  "ubicacion_lat", "ubicacion_lng",
].includes(c));
const PRODUCTS_AUTH_UPDATE = [
  "allow_appointments", "appointment_duration_minutes", "appointment_end_time", "appointment_start_time",
  "color", "delivery_radius_km", "descripcion", "descripcion_en", "estado", "estatus", "galeria_imagenes",
  "gallery_layout", "gallery_sizes", "imagen_principal", "modo_precio", "precio", "precio_negociable", "slug",
  "sort_order", "tipo_entrega", "titulo", "titulo_en", "ubicacion", "ubicacion_geo", "updated_at",
];
const REVIEWS_AUTH_UPDATE = ["respuesta", "respuesta_fecha"];

// Columnas que produccion tiene y ninguna migracion del repo crea.
const SOLO_EN_PRODUCCION = ["estado"];
const PRODUCTS_REPO = PRODUCTS.filter((c) => !SOLO_EN_PRODUCCION.includes(c));
const PRODUCTS_AUTH_UPDATE_REPO = PRODUCTS_AUTH_UPDATE.filter((c) => !SOLO_EN_PRODUCCION.includes(c));

const PII = ["email", "telefono", "rfc", "ubicacion_lat", "ubicacion_lng", "fcm_token"];

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

function tabla(nombre: string, columnas: string[], extra: string[] = []): string {
  const defs = [...columnas, ...extra].map((c) => (c === "id" ? "id uuid PRIMARY KEY" : `${c} text`));
  return `CREATE TABLE public.${nombre} (${defs.join(", ")});`;
}

function esquema(columnasProducts: string[]): string {
  return `
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ${tabla("profiles", PROFILES)}
    ${tabla("products_services", columnasProducts)}
    ${tabla("reviews", REVIEWS)}
    INSERT INTO public.profiles (id, nombre, email) VALUES ('00000000-0000-4000-8000-000000000001', 'Ana', 'ana@ejemplo.mx');
    INSERT INTO public.products_services (id, titulo, vistas_count) VALUES ('00000000-0000-4000-8000-000000000002', 'Silla', '3');
    INSERT INTO public.reviews (id, rating, respuesta) VALUES ('00000000-0000-4000-8000-000000000003', '5', NULL);
  `;
}

/** Como deja la base el repo: los permisos por defecto de Supabase (ALL a todos). */
const REPO = `GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;`;

/** Como esta produccion para estas tres tablas (y otras entradas que no se tocan). */
function produccion(): string {
  const cols = (lista: string[]) => lista.join(", ");
  return `
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT SELECT (${cols(PROFILES_ANON_SELECT)}) ON public.profiles TO anon;
    GRANT SELECT (${cols(PROFILES_AUTH_SELECT)}) ON public.profiles TO authenticated;
    GRANT UPDATE (foto, fcm_token) ON public.profiles TO authenticated;
    GRANT INSERT (bio, email, foto, id, nombre, telefono, ubicacion_lat, ubicacion_lng, username) ON public.profiles TO authenticated;
    GRANT SELECT (id, titulo, precio, slug) ON public.products_services TO anon, authenticated;
    GRANT UPDATE (${cols(PRODUCTS_AUTH_UPDATE)}, ubicacion_precision) ON public.products_services TO authenticated;
    GRANT INSERT, DELETE ON public.products_services TO authenticated;
    GRANT SELECT ON public.reviews TO anon, authenticated;
    GRANT INSERT ON public.reviews TO authenticated;
    GRANT UPDATE (${cols(REVIEWS_AUTH_UPDATE)}) ON public.reviews TO authenticated;
  `;
}

async function main() {
  const migracion = await readFile(path.join(root, ARCHIVO), "utf8");

  async function columnasCon(db: PGlite, rol: string, tablaNombre: string, privilegio: string): Promise<string[]> {
    const { rows } = await db.query<{ attname: string }>(
      `SELECT attname FROM pg_attribute
        WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
          AND has_column_privilege($2, $1::regclass, attname, $3)
        ORDER BY attname`,
      [`public.${tablaNombre}`, rol, privilegio],
    );
    return rows.map((fila) => fila.attname);
  }

  async function deTabla(db: PGlite, rol: string, tablaNombre: string, privilegio: string): Promise<boolean> {
    const { rows } = await db.query<{ tiene: boolean }>(
      "SELECT has_table_privilege($1, $2, $3) AS tiene",
      [rol, `public.${tablaNombre}`, privilegio],
    );
    return rows[0]?.tiene === true;
  }

  /** Todas las ACL de las tres tablas, de tabla y de columna, tal cual. */
  async function foto(db: PGlite): Promise<string> {
    const { rows } = await db.query<{ fila: string }>(
      `SELECT c.relname || '|' || coalesce(c.relacl::text, '') AS fila FROM pg_class c
        WHERE c.oid IN ('public.profiles'::regclass, 'public.products_services'::regclass, 'public.reviews'::regclass)
       UNION ALL
       SELECT a.attrelid::regclass::text || '.' || a.attname || '|' || coalesce(a.attacl::text, '') FROM pg_attribute a
        WHERE a.attrelid IN ('public.profiles'::regclass, 'public.products_services'::regclass, 'public.reviews'::regclass)
          AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY 1`,
    );
    return rows.map((fila) => fila.fila).join("\n");
  }

  async function como<T>(db: PGlite, rol: string, fn: () => Promise<T>): Promise<T> {
    await db.exec(`SET ROLE ${rol}`);
    try {
      return await fn();
    } finally {
      await db.exec("RESET ROLE");
    }
  }

  const denegado = (error: { code?: string }) => error.code === "42501";
  const verificacion = migracion.match(/DO \$verify\$[\s\S]*?\$verify\$;/);

  // --- La base del repo -------------------------------------------------------
  const repo = new PGlite();
  try {
    await repo.exec(esquema(PRODUCTS_REPO));
    await repo.exec(REPO);

    await check("antes, en la base del repo anon leia email y authenticated escribia contadores", async () => {
      assert.ok((await columnasCon(repo, "anon", "profiles", "SELECT")).includes("email"));
      assert.ok((await columnasCon(repo, "authenticated", "products_services", "UPDATE")).includes("vistas_count"));
      assert.ok((await columnasCon(repo, "authenticated", "reviews", "UPDATE")).includes("rating"));
    });

    const otrasAntes = {
      insertProfiles: await deTabla(repo, "authenticated", "profiles", "INSERT"),
      selectProducts: await deTabla(repo, "anon", "products_services", "SELECT"),
      servicio: await deTabla(repo, "service_role", "profiles", "SELECT"),
    };

    await repo.exec(migracion);

    await check("ya no queda SELECT ni UPDATE de tabla entera en las tres", async () => {
      for (const rol of ["anon", "authenticated"]) {
        assert.equal(await deTabla(repo, rol, "profiles", "SELECT"), false, `${rol} SELECT profiles`);
        assert.equal(await deTabla(repo, rol, "products_services", "UPDATE"), false, `${rol} UPDATE products_services`);
        assert.equal(await deTabla(repo, rol, "reviews", "UPDATE"), false, `${rol} UPDATE reviews`);
      }
    });

    await check("quedan exactamente las columnas de produccion", async () => {
      assert.deepEqual(await columnasCon(repo, "anon", "profiles", "SELECT"), [...PROFILES_ANON_SELECT].sort());
      assert.deepEqual(await columnasCon(repo, "authenticated", "profiles", "SELECT"), [...PROFILES_AUTH_SELECT].sort());
      assert.deepEqual(await columnasCon(repo, "authenticated", "products_services", "UPDATE"), [...PRODUCTS_AUTH_UPDATE_REPO].sort());
      assert.deepEqual(await columnasCon(repo, "authenticated", "reviews", "UPDATE"), [...REVIEWS_AUTH_UPDATE].sort());
      assert.deepEqual(await columnasCon(repo, "anon", "products_services", "UPDATE"), []);
      assert.deepEqual(await columnasCon(repo, "anon", "reviews", "UPDATE"), []);
    });

    await check("sin sesion se lee el perfil publico pero no los datos personales", async () => {
      const { rows } = await como(repo, "anon", () => repo.query<{ nombre: string }>("SELECT nombre FROM public.profiles"));
      assert.deepEqual(rows, [{ nombre: "Ana" }]);
      for (const columna of PII) {
        await assert.rejects(() => como(repo, "anon", () => repo.query(`SELECT ${columna} FROM public.profiles`)), denegado, columna);
        await assert.rejects(() => como(repo, "authenticated", () => repo.query(`SELECT ${columna} FROM public.profiles`)), denegado, columna);
      }
      await assert.rejects(() => como(repo, "anon", () => repo.query("SELECT * FROM public.profiles")), denegado);
    });

    await check("con sesion se edita la publicacion pero no sus contadores ni su dueno", async () => {
      await como(repo, "authenticated", () => repo.query("UPDATE public.products_services SET titulo = 'Silla roja'"));
      for (const columna of ["vistas_count", "ventas_count", "favoritos_count", "creador_id", "is_hidden", "categoria_id"]) {
        await assert.rejects(
          () => como(repo, "authenticated", () => repo.query(`UPDATE public.products_services SET ${columna} = NULL`)),
          denegado,
          columna,
        );
      }
    });

    await check("en una resena solo se escribe la respuesta", async () => {
      await como(repo, "authenticated", () => repo.query("UPDATE public.reviews SET respuesta = 'Gracias', respuesta_fecha = 'hoy'"));
      for (const columna of ["rating", "visible", "is_hidden", "comentario", "reviewer_id", "reportada"]) {
        await assert.rejects(
          () => como(repo, "authenticated", () => repo.query(`UPDATE public.reviews SET ${columna} = NULL`)),
          denegado,
          columna,
        );
      }
    });

    await check("los demas privilegios no cambian", async () => {
      assert.equal(await deTabla(repo, "authenticated", "profiles", "INSERT"), otrasAntes.insertProfiles);
      assert.equal(await deTabla(repo, "anon", "products_services", "SELECT"), otrasAntes.selectProducts);
      assert.equal(await deTabla(repo, "service_role", "profiles", "SELECT"), otrasAntes.servicio);
    });

    await check("la migracion es reaplicable y deja las mismas ACL", async () => {
      const antes = await foto(repo);
      await repo.exec(migracion);
      assert.equal(await foto(repo), antes);
    });

    await check("la verificacion salta si vuelve un privilegio de tabla o una columna prohibida", async () => {
      assert.ok(verificacion, "la migracion trae su bloque de verificacion");
      await repo.exec(verificacion[0]);
      const regresiones = [
        "GRANT SELECT ON public.profiles TO anon",
        "GRANT SELECT (email) ON public.profiles TO authenticated",
        "GRANT UPDATE (vistas_count) ON public.products_services TO authenticated",
        "GRANT UPDATE ON public.reviews TO authenticated",
        "GRANT UPDATE (titulo) ON public.products_services TO anon",
      ];
      for (const regresion of regresiones) {
        await repo.exec(regresion);
        await assert.rejects(() => repo.exec(verificacion[0]), (error: { code?: string }) => error.code === "P0001", regresion);
        await repo.exec(regresion.replace(/^GRANT/, "REVOKE").replace(/ TO /, " FROM "));
        await repo.exec(migracion);
      }
      await repo.exec(verificacion[0]);
    });
  } finally {
    await repo.close();
  }

  // --- La base del repo el dia que se declare estado --------------------------
  const conEstado = new PGlite();
  try {
    await conEstado.exec(esquema(PRODUCTS));
    await conEstado.exec(REPO);
    await conEstado.exec(migracion);

    await check("si algun dia el repo crea estado, tambien queda con su UPDATE", async () => {
      assert.deepEqual(
        await columnasCon(conEstado, "authenticated", "products_services", "UPDATE"),
        [...PRODUCTS_AUTH_UPDATE].sort(),
      );
    });
  } finally {
    await conEstado.close();
  }

  // --- La base del repo con un GRANT de columna anterior ---------------------
  // Un REVOKE de tabla entera se lleva tambien los GRANT de columna. Si una
  // migracion anterior concedio una columna que esta lista no nombra (como
  // ubicacion_precision, que trae #101), la base del repo la perderia y editar
  // daria 42501, como paso con modo_precio.
  const conGrantPrevio = new PGlite();
  try {
    await conGrantPrevio.exec(esquema([...PRODUCTS_REPO, "ubicacion_precision"]));
    await conGrantPrevio.exec(REPO);
    await conGrantPrevio.exec(`
      GRANT SELECT (ubicacion_precision), UPDATE (ubicacion_precision) ON public.products_services TO authenticated;
    `);
    await conGrantPrevio.exec(migracion);

    await check("un GRANT de columna que ya estaba no se pierde al quitar el de tabla", async () => {
      assert.deepEqual(
        await columnasCon(conGrantPrevio, "authenticated", "products_services", "UPDATE"),
        [...PRODUCTS_AUTH_UPDATE_REPO, "ubicacion_precision"].sort(),
      );
      await como(conGrantPrevio, "authenticated", () =>
        conGrantPrevio.query("UPDATE public.products_services SET ubicacion_precision = 'barrio'"));
    });
  } finally {
    await conGrantPrevio.close();
  }

  // --- Produccion ------------------------------------------------------------
  // ubicacion_precision existe en produccion (la trae #101) y no en el repo:
  // la migracion no la nombra y no la toca.
  const prod = new PGlite();
  try {
    await prod.exec(esquema([...PRODUCTS, "ubicacion_precision"]));
    await prod.exec(produccion());

    await check("en produccion la migracion no cambia ni una entrada de ACL", async () => {
      const antes = await foto(prod);
      await prod.exec(migracion);
      assert.equal(await foto(prod), antes);
    });

    await check("y su verificacion pasa con el estado de produccion", async () => {
      assert.ok(verificacion);
      await prod.exec(verificacion[0]);
    });
  } finally {
    await prod.close();
  }

  console.log(`\n${checks} checks en verde`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
