// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222220000_citas_solo_cambian_de_estado: el candado de las citas que ya
// tiene produccion queda en las migraciones, igual que alli.
//
// La tabla y sus politicas salen de las migraciones que las crearon, no de una copia. Los
// cambios entran con SET ROLE authenticated, como desde la app.
//
//   pnpm exec tsx scripts/test-citas-solo-cambian-de-estado-sql.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");
const md5 = (texto: string) => createHash("md5").update(texto).digest("hex");

const NOMBRE = "20261222220000_citas_solo_cambian_de_estado";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENDE = id(1);
const ANA = id(2);
const BETO = id(3);
const CORTE = id(11);
const TINTE = id(12);

/** La funcion como se leyo en produccion el 22-dic-2026, con saltos de linea de Windows. */
const CUERPO_VIVO = `
BEGIN
  IF NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
     OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
     OR NEW.appointment_date IS DISTINCT FROM OLD.appointment_date
     OR NEW.appointment_start IS DISTINCT FROM OLD.appointment_start
     OR NEW.appointment_end IS DISTINCT FROM OLD.appointment_end THEN
    RAISE EXCEPTION 'solo se puede cambiar el estado de la cita';
  END IF;
  IF OLD.status IN ('cancelled','completed') THEN
    RAISE EXCEPTION 'la cita ya esta % y no se puede modificar', OLD.status;
  END IF;
  RETURN NEW;
END;
`.replace(/\n/g, "\r\n");
const MD5_VIVO = "467b058d298c1b06afa875fdae1ac773";
const MD5_SIN_CR = "da80eee632fe9592e772653498b3dded";

const candadoVivo = (cuerpo = CUERPO_VIVO) => `
  CREATE FUNCTION public.appointments_guard_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$${cuerpo}$function$;
  REVOKE EXECUTE ON FUNCTION public.appointments_guard_update() FROM PUBLIC;
  CREATE TRIGGER appointments_guard_update_trg BEFORE UPDATE ON public.appointments
    FOR EACH ROW EXECUTE FUNCTION public.appointments_guard_update();`;

async function abrirBase({ candado = "" } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY);
    INSERT INTO public.profiles VALUES ('${VENDE}'), ('${ANA}'), ('${BETO}');
    INSERT INTO public.products_services VALUES ('${CORTE}'), ('${TINTE}');`);
  await db.exec(await leer("supabase/migrations/20260412000001_appointments.sql"));
  await db.exec(await leer("supabase/migrations/20260424000001_appointment_reminders.sql"));
  if (candado) await db.exec(candado);
  return db;
}

async function como<T>(db: PGlite, rol: "authenticated" | "service_role", quien: string, hacer: () => Promise<T>) {
  await db.exec(`SET ROLE ${rol}; SELECT set_config('request.jwt.claim.sub', '${quien}', false)`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

let turno = 8;
/** Una cita nueva de Ana con quien vende, cada una a su hora. */
async function cita(db: PGlite, estado = "confirmed") {
  turno += 1;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO public.appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end, status)
     VALUES ($1, $2, $3, '2027-01-04', $4, $5, $6) RETURNING id`,
    [CORTE, ANA, VENDE, `${turno}:00`, `${turno}:30`, estado]);
  return rows[0]!.id;
}

/** El cambio que hace una persona sobre la cita, y cuantas filas toco. */
const cambiar = (db: PGlite, cual: string, cambio: string, { quien = ANA, rol = "authenticated" as "authenticated" | "service_role" } = {}) =>
  como(db, rol, quien, async () =>
    (await db.query(`UPDATE public.appointments SET ${cambio} WHERE id = $1`, [cual])).affectedRows);

const candadoDe = async (db: PGlite) =>
  (await db.query<{ cuerpo: string; definer: boolean; ruta: string; permisos: string; disparador: string; activo: string }>(
    `SELECT md5(replace(p.prosrc, E'\\r', '')) AS cuerpo, p.prosecdef AS definer, array_to_string(p.proconfig, ' ') AS ruta,
            array_to_string(ARRAY(SELECT split_part(x::text, '=', 1) FROM unnest(p.proacl) x ORDER BY 1), ' ') AS permisos,
            pg_get_triggerdef(t.oid) AS disparador, t.tgenabled::text AS activo
       FROM pg_proc p LEFT JOIN pg_trigger t ON t.tgfoid = p.oid
      WHERE p.oid = to_regprocedure('public.appointments_guard_update()')`)).rows;

type ErrorPg = { code?: string; message?: string };
const SOLO_EL_ESTADO = (error: ErrorPg) => error.code === "P0001" && /solo se puede cambiar el estado de la cita/.test(error.message ?? "");
const YA_CERRADA = (estado: string) => (error: ErrorPg) => error.code === "P0001" && (error.message ?? "").includes(`la cita ya esta ${estado}`);

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);

  await check("la copia de la funcion que usa esta prueba es la de produccion", async () => {
    assert.equal(md5(CUERPO_VIVO), MD5_VIVO);
    assert.equal(md5(CUERPO_VIVO.replace(/\r/g, "")), MD5_SIN_CR);
  });

  await check("con las migraciones de antes la base no tenia el candado", async () => {
    const db = await abrirBase();
    assert.equal(await cambiar(db, await cita(db), "appointment_start = '12:00'"), 1);
  });

  const db = await abrirBase();
  await check("se aplica en una base sin el candado, y otra vez sobre si misma, venga con los saltos de linea que venga", async () => {
    await db.exec(migracion.replaceAll("\n", "\r\n"));
    const conRetornos = await candadoDe(db);
    await db.exec(migracion);
    assert.deepEqual(await candadoDe(db), conRetornos);
  });

  await check("ni quien compra ni quien vende cambia la hora, el dia, la publicacion ni las personas", async () => {
    const cual = await cita(db);
    for (const cambio of [
      "appointment_date = '2027-01-05'", "appointment_start = '07:00'", "appointment_end = '23:00'",
      `product_id = '${TINTE}'`, `buyer_id = '${BETO}'`, `seller_id = '${BETO}'`,
      "status = 'cancelled', appointment_start = '07:00'",
    ]) {
      for (const quien of [ANA, VENDE]) await assert.rejects(cambiar(db, cual, cambio, { quien }), SOLO_EL_ESTADO, cambio);
    }
  });

  await check("las dos partes pueden cancelar, y una cancelada ya no cambia", async () => {
    for (const quien of [ANA, VENDE]) {
      const cual = await cita(db);
      assert.equal(await cambiar(db, cual, "status = 'cancelled'", { quien }), 1);
      await assert.rejects(cambiar(db, cual, "status = 'confirmed'", { quien }), YA_CERRADA("cancelled"));
      await assert.rejects(cambiar(db, cual, "notes = 'otra'", { quien }), YA_CERRADA("cancelled"));
    }
  });

  await check("una completada tampoco cambia", async () => {
    const cual = await cita(db, "completed");
    await assert.rejects(cambiar(db, cual, "status = 'confirmed'"), YA_CERRADA("completed"));
  });

  await check("los recordatorios siguen marcando las que envian", async () => {
    const cual = await cita(db);
    assert.equal(await cambiar(db, cual, "reminder_1d_sent = true, reminder_1h_sent = true", { rol: "service_role" }), 1);
  });

  await check("en una base que ya lo tenia queda el mismo, con los mismos permisos", async () => {
    const viva = await abrirBase({ candado: candadoVivo() });
    const antes = await candadoDe(viva);
    await viva.exec(migracion);
    assert.deepEqual(await candadoDe(viva), antes);
    assert.deepEqual(antes, await candadoDe(db));
    assert.deepEqual(antes, [{
      cuerpo: MD5_SIN_CR, definer: true, ruta: "search_path=public, pg_temp",
      permisos: "anon authenticated postgres service_role",
      disparador: "CREATE TRIGGER appointments_guard_update_trg BEFORE UPDATE ON public.appointments FOR EACH ROW EXECUTE FUNCTION appointments_guard_update()",
      activo: "O",
    }]);
  });

  await check("si alguien cambio la funcion o apago el disparador, no se aplica nada", async () => {
    const otra = await abrirBase({ candado: candadoVivo(CUERPO_VIVO.replace("'cancelled','completed'", "'cancelled'")) });
    const apagado = await abrirBase({ candado: `${candadoVivo()} ALTER TABLE public.appointments DISABLE TRIGGER appointments_guard_update_trg;` });
    const distinto = await abrirBase({ candado: candadoVivo().replace("BEFORE UPDATE ON", "BEFORE UPDATE OF status ON") });
    for (const [base, motivo] of [
      [otra, /appointments_guard_update no es la que se esperaba/],
      [apagado, /appointments_guard_update_trg no es el que se esperaba/],
      [distinto, /appointments_guard_update_trg no es el que se esperaba/],
    ] as const) {
      const antes = await candadoDe(base);
      await assert.rejects(base.exec(migracion), motivo);
      assert.deepEqual(await candadoDe(base), antes);
    }
  });

  await check("la reversion solo borra la fila del registro: el candado ya estaba", async () => {
    await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text)");
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222220000', 'citas_solo_cambian_de_estado'), ('1', 'otra')");
    const antes = await candadoDe(db);
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await candadoDe(db), antes);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
  });

  console.log(`\n${checks} comprobaciones de ${NOMBRE} en verde.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
