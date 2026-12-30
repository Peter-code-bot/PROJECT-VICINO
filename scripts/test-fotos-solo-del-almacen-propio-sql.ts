// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231007700_fotos_solo_del_almacen_propio: con sesion, una publicacion o una solicitud solo guarda fotos nuevas que
// esten en el almacen del proyecto, en la carpeta de su duena; las que ya tenia se quedan, y el servidor escribe como antes.
//
//   pnpm exec tsx scripts/test-fotos-solo-del-almacen-propio-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");
const NOMBRE = "20261231007700_fotos_solo_del_almacen_propio";
const [ANA, BETO] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
const PROYECTO = "https://proyecto.supabase.co";
const de = (quien: string, archivo = "foto.jpg", base = PROYECTO) => `${base}/storage/v1/object/public/product-media/${quien}/${archivo}`;
const AJENA = "https://images.unsplash.com/photo-1?w=800";

const MALAS = [
  AJENA,
  de(BETO),
  de(ANA, "foto.jpg", "https://otro.supabase.co"),
  de(ANA, "foto.jpg", "https://proyecto.supabase.co.ejemplo.com"),
  de(ANA, "foto.jpg", "http://proyecto.supabase.co"),
  de(ANA).replace("product-media", "avatars"),
  de(ANA, `../${BETO}/foto.jpg`),
  de(ANA, "%2e%2e/foto.jpg"),
  de(ANA, "foto.jpg?otra=1"),
  de(ANA, "foto.jpg#otra"),
  de(ANA, "foto.jpg\n"),
  de(ANA, ""),
  ` ${de(ANA)}`,
  "javascript:alert(1)",
];

async function main() {
  const db = new PGlite();
  let pasan = 0;
  const sesion = async <T>(quien: string | null, fn: () => Promise<T>, iss: string | null = `${PROYECTO}/auth/v1`): Promise<T> => {
    const claims = quien ? JSON.stringify({ sub: quien, ...(iss ? { iss } : {}) }) : "";
    await db.exec(`SET ROLE ${quien ? "authenticated" : "service_role"}; SET request.jwt.claims = '${claims}';`);
    try { return await fn(); } finally { await db.exec("RESET ROLE; RESET request.jwt.claims;"); }
  };
  const publica = (portada: string | null, galeria: (string | null)[] | null = []) =>
    db.query<{ id: string }>("INSERT INTO public.products_services (creador_id, imagen_principal, galeria_imagenes) VALUES ($1, $2, $3) RETURNING id", [ANA, portada, galeria]);
  const pide = (foto: string | null) =>
    db.query<{ id: string }>("INSERT INTO public.purchase_requests (buyer_id, image_url) VALUES ($1, $2) RETURNING id", [ANA, foto]);
  const rechaza = (p: Promise<unknown>, que: string) =>
    assert.rejects(p, (e: { code?: string; detail?: string }) => e.code === "22023" && e.detail === "foto", que);
  const prueba = async (que: string, fn: () => Promise<void>) => {
    await db.exec("DELETE FROM public.products_services; DELETE FROM public.purchase_requests;");
    await fn();
    pasan += 1;
    console.log(`ok ${que}`);
  };
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const aplica = () => db.exec(`BEGIN;\n${migracion}\nCOMMIT;`);

  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE SCHEMA vicino_private;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
      CREATE TABLE public.products_services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creador_id uuid NOT NULL, titulo text,
        imagen_principal text, galeria_imagenes text[] DEFAULT '{}');
      CREATE TABLE public.purchase_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid NOT NULL, status text, image_url text);
      GRANT ALL ON public.products_services, public.purchase_requests TO authenticated, service_role;`);
    await aplica();
    await aplica();

    await prueba("las fotos propias entran: foto, video convertido, solicitud, y sin foto", async () => {
      await sesion(ANA, async () => {
        await publica(de(ANA), [de(ANA), de(ANA, "processed/b-1.mp4")]);
        await publica(null, null);
        await publica(null, []);
        await pide(de(ANA, `solicitudes-${BETO}.jpg`));
        await pide(null);
      });
      await sesion(ANA, async () => void (await pide(de(ANA, "a.jpg", "http://127.0.0.1:54321"))), "http://127.0.0.1:54321/auth/v1");
    });

    await prueba("lo ajeno no entra: ni de portada, ni en la galeria, ni en una solicitud", async () => {
      await sesion(ANA, async () => {
        for (const mala of MALAS) {
          await rechaza(publica(mala), `portada ${mala}`);
          await rechaza(publica(de(ANA), [de(ANA), mala]), `galeria ${mala}`);
          await rechaza(pide(mala), `solicitud ${mala}`);
        }
      });
    });

    await prueba("sin saber de que proyecto es la sesion, no entra ninguna nueva", async () => {
      for (const iss of [null, "https://proyecto.supabase.co", "http://proyecto.supabase.co/auth/v1", "https://a@proyecto.supabase.co/auth/v1"]) {
        await sesion(ANA, async () => { await rechaza(publica(de(ANA)), String(iss)); await publica(null); }, iss);
      }
    });

    await prueba("las de antes se quedan: se edita lo demas, se reacomodan y se quitan, pero no se agregan", async () => {
      const [producto, solicitud] = await sesion(null, async () => [(await publica(AJENA, [AJENA, de(ANA)])).rows[0]!.id, (await pide(AJENA)).rows[0]!.id]);
      await sesion(ANA, async () => {
        const cambia = (que: string, ...v: unknown[]) => db.query(`UPDATE public.products_services SET ${que} WHERE id = $1`, [producto, ...v]);
        await cambia("titulo = 'Otro', imagen_principal = imagen_principal");
        await cambia("imagen_principal = $2, galeria_imagenes = $3", de(ANA), [de(ANA), AJENA]);
        await rechaza(cambia("galeria_imagenes = $2", [de(ANA), AJENA, `${AJENA}&otra`]), "una ajena nueva");
        await cambia("galeria_imagenes = $2", [de(ANA)]);
        await rechaza(cambia("galeria_imagenes = $2", [de(ANA), AJENA]), "volver a poner la que se quito");
        await db.query("UPDATE public.purchase_requests SET status = 'closed', image_url = image_url WHERE id = $1", [solicitud]);
        await rechaza(db.query("UPDATE public.purchase_requests SET image_url = 'https://ejemplo.com/a.jpg' WHERE id = $1", [solicitud]), "otra ajena");
      });
    });

    await prueba("el servidor escribe como antes, y la funcion no se puede llamar desde la app", async () => {
      await sesion(null, async () => { await publica(AJENA, [AJENA]); await pide(AJENA); });
      await assert.rejects(sesion(ANA, () => db.query("SELECT vicino_private.fotos_del_almacen_propio()")), /permission denied/);
    });

    await prueba("el regreso se puede repetir y la migracion vuelve a entrar", async () => {
      await db.exec(reversion);
      await db.exec(reversion);
      await sesion(ANA, async () => { await publica(AJENA); await pide(AJENA); });
      await aplica();
      await sesion(ANA, async () => { await rechaza(publica(AJENA), "portada"); await rechaza(pide(AJENA), "solicitud"); });
    });
  } finally {
    await db.close();
  }
  console.log(`${pasan} de ${pasan} pasan`);
}

void main();
