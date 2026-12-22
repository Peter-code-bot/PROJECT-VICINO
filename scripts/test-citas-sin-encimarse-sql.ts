// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222200000_citas_sin_encimarse: dos citas vivas de una misma publicacion
// no comparten ni un minuto, y la pantalla puede preguntar que ratos estan apartados.
//
// La tabla, su indice y la regla para agendar salen de las migraciones que los crearon, no
// de una copia. Las citas entran con SET ROLE authenticated, como desde la app.
//
// No prueba dos citas al mismo tiempo: PGlite tiene una sola conexion.
//
//   pnpm exec tsx scripts/test-citas-sin-encimarse-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261222200000_citas_sin_encimarse";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENDE = id(1);
const ANA = id(2);
const BETO = id(3);
const CORTE = id(11);
const TINTE = id(12);

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

/** Como esta en produccion el 22-dic-2026, con los saltos de linea de Windows con que se guardo. */
const VIVA = `CREATE FUNCTION public.get_booked_slots(p_product_id uuid, p_date date)
 RETURNS TABLE(appointment_start time without time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.appointment_start FROM public.appointments a
  WHERE a.product_id = p_product_id AND a.appointment_date = p_date AND a.status = 'confirmed';
$function$;`.replace(/\n/g, "\r\n");

async function abrirBase({ conFuncionViva = true } = {}) {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  const hueco = await leer("supabase/migrations/20260826140000_appointments_slot_reuse_and_notify.sql");
  const suspension = await leer("supabase/migrations/20260912120000_suspension_impide_escribir.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard;
    GRANT USAGE ON SCHEMA auth, vicino_guard TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY, creador_id uuid, estatus public.listing_status DEFAULT 'disponible', is_hidden boolean DEFAULT false);
    INSERT INTO public.profiles VALUES ('${VENDE}'), ('${ANA}'), ('${BETO}');`);
  await db.exec(tramo(citas, "ALTER TABLE products_services ADD COLUMN IF NOT EXISTS allow_appointments", "INTEGER DEFAULT 60;"));
  await db.exec(tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);").replace(/,\n\s*UNIQUE\([^)]*\)/, ""));
  await db.exec(tramo(hueco, "CREATE UNIQUE INDEX IF NOT EXISTS appointments_slot_activo_uniq", "WHERE status <> 'cancelled';"));
  await db.exec(`
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Buyers can book appointments" ON public.appointments FOR INSERT TO authenticated WITH CHECK (false);
    CREATE POLICY "Participants view appointments" ON public.appointments FOR SELECT TO authenticated
      USING (auth.uid() = buyer_id OR auth.uid() = seller_id);`);
  await db.exec(tramo(suspension, 'alter policy "Buyers can book appointments"', ");\n\n"));
  await db.exec(`INSERT INTO public.products_services (id, creador_id, allow_appointments) VALUES
    ('${CORTE}', '${VENDE}', true), ('${TINTE}', '${VENDE}', true);`);
  if (conFuncionViva) await db.exec(VIVA);
  return db;
}

async function como<T>(db: PGlite, quien: string | null, hacer: () => Promise<T>) {
  await db.exec(`SET ROLE ${quien ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub', '${quien ?? ""}', false)`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** La misma escritura que hace la app en appointment-scheduler.tsx. */
const agendar = (db: PGlite, dia: string, inicio: string, fin: string, { quien = ANA, que = CORTE } = {}) =>
  como(db, quien, async () =>
    (await db.query<{ id: string; appointment_end: string }>(
      `INSERT INTO appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, appointment_end`, [que, quien, VENDE, dia, inicio, fin])).rows[0]);

const duracion = (db: PGlite, minutos: number | null, que = CORTE) =>
  db.query("UPDATE products_services SET appointment_duration_minutes = $1 WHERE id = $2", [minutos, que]);
const estado = (db: PGlite, cita: string, nuevo: string) =>
  db.query("UPDATE appointments SET status = $1 WHERE id = $2", [nuevo, cita]);
const guardadas = async (db: PGlite) =>
  (await db.query<{ cita: string }>(
    `SELECT to_char(appointment_date, 'MM-DD') || ' ' || to_char(appointment_start, 'HH24:MI') || '-' || to_char(appointment_end, 'HH24:MI') AS cita
       FROM appointments ORDER BY appointment_date, appointment_start`)).rows.map(({ cita }) => cita);
const horas = async (db: PGlite, dia: string) =>
  (await db.query<{ h: string }>("SELECT to_char(appointment_start, 'HH24:MI') AS h FROM get_booked_slots($1, $2) ORDER BY 1", [CORTE, dia]))
    .rows.map(({ h }) => h);
const ratos = async (db: PGlite, dia: string) =>
  (await db.query<{ r: string }>(
    `SELECT to_char(appointment_date, 'MM-DD') || ' ' || to_char(appointment_start, 'HH24:MI') || '-' || to_char(appointment_end, 'HH24:MI') AS r
       FROM get_booked_ranges($1, $2)`, [CORTE, dia])).rows.map(({ r }) => r);

type ErrorPg = { code?: string; message?: string };
/** 23505: lo que la app publicada ya contesta con «Ese horario acaba de ocuparse». */
const OCUPADO = (error: ErrorPg) => error.code === "23505" && /ese horario ya esta ocupado/.test(error.message ?? "");
const SIN_PERMISO = (error: ErrorPg) => error.code === "42501";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);

  await check("antes de la migracion, dos citas a horas distintas se guardan aunque se crucen", async () => {
    const db = await abrirBase();
    await agendar(db, "2027-01-04", "10:00", "11:00");
    await agendar(db, "2027-01-04", "10:30", "11:00", { quien: BETO });
    assert.deepEqual(await guardadas(db), ["01-04 10:00-11:00", "01-04 10:30-11:00"]);
  });

  const db = await abrirBase();
  await check("se aplica sobre la funcion viva, y otra vez sobre si misma", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
  });

  await check("tambien en una base que no la tenia, con los mismos permisos que en produccion", async () => {
    const nueva = await abrirBase({ conFuncionViva: false });
    await nueva.exec(migracion);
    for (const base of [db, nueva]) {
      const { rows } = await base.query<{ acl: string }>(
        `SELECT array_to_string(ARRAY(SELECT split_part(x::text, '=', 1) FROM unnest(proacl) x ORDER BY 1), ' ') AS acl
           FROM pg_proc WHERE proname = 'get_booked_slots'`);
      assert.deepEqual(rows, [{ acl: "anon authenticated postgres service_role" }]);
    }
  });

  await check("si alguien cambio la funcion viva, no se aplica nada", async () => {
    const otra = await abrirBase({ conFuncionViva: false });
    await otra.exec(VIVA.replace("a.status = 'confirmed'", "a.status = 'completed'"));
    await assert.rejects(otra.exec(migracion), /get_booked_slots no es la que se esperaba/);
    const { rows } = await otra.query("SELECT 1 FROM pg_proc WHERE proname IN ('get_booked_ranges', 'appointments_sin_encimarse')");
    assert.equal(rows.length, 0);
  });

  await check("con una cita de 10 a 11, si la duracion baja a 30 no entra otra a las 10:30", async () => {
    await agendar(db, "2027-01-04", "10:00", "11:00");
    await duracion(db, 30);
    await assert.rejects(agendar(db, "2027-01-04", "10:30", "11:00", { quien: BETO }), OCUPADO);
    // Las que solo tocan el borde si caben.
    await agendar(db, "2027-01-04", "09:30", "10:00", { quien: BETO });
    await agendar(db, "2027-01-04", "11:00", "11:30", { quien: BETO });
    assert.deepEqual(await guardadas(db), ["01-04 09:30-10:00", "01-04 10:00-11:00", "01-04 11:00-11:30"]);
  });

  await check("si la duracion sube, tampoco entra la que alcanza a la siguiente", async () => {
    await duracion(db, 60);
    await assert.rejects(agendar(db, "2027-01-04", "09:00", "10:00", { quien: BETO }), OCUPADO);
    await agendar(db, "2027-01-04", "08:30", "09:30", { quien: BETO });
  });

  await check("la que pasa de medianoche ocupa tambien el dia siguiente", async () => {
    await agendar(db, "2027-01-05", "23:30", "00:30");
    await assert.rejects(agendar(db, "2027-01-06", "00:00", "01:00", { quien: BETO }), OCUPADO);
    await agendar(db, "2027-01-06", "00:30", "01:30", { quien: BETO });
    await assert.rejects(agendar(db, "2027-01-05", "22:45", "23:45", { quien: BETO }), OCUPADO);
    // Y al reves: una de noche que alcanza a la de la madrugada siguiente.
    await agendar(db, "2027-01-08", "00:15", "01:15");
    await assert.rejects(agendar(db, "2027-01-07", "23:30", "00:30", { quien: BETO }), OCUPADO);
  });

  await check("una de 24 horas ocupa el dia entero, y nada mas", async () => {
    await duracion(db, 1440);
    await agendar(db, "2027-02-01", "09:00", "09:00");
    await duracion(db, 60);
    await assert.rejects(agendar(db, "2027-02-02", "08:00", "09:00", { quien: BETO }), OCUPADO);
    await agendar(db, "2027-02-02", "09:00", "10:00", { quien: BETO });
    await agendar(db, "2027-02-01", "08:00", "09:00", { quien: BETO });
  });

  await check("cancelar libera el rato; completarla no", async () => {
    const cita = await agendar(db, "2027-03-01", "10:00", "11:00");
    await estado(db, cita!.id, "cancelled");
    const otra = await agendar(db, "2027-03-01", "10:30", "11:30", { quien: BETO });
    await estado(db, otra!.id, "completed");
    await assert.rejects(agendar(db, "2027-03-01", "11:00", "12:00"), OCUPADO);
    assert.deepEqual(await horas(db, "2027-03-01"), ["10:30"]);
  });

  await check("dos servicios de la misma persona a la misma hora se quedan permitidos", async () => {
    await agendar(db, "2027-03-01", "10:30", "11:30", { que: TINTE });
  });

  await check("la hora de fin sale de la publicacion, no de lo que manda la pantalla", async () => {
    const larga = await agendar(db, "2027-04-01", "10:00", "23:59");
    assert.equal(larga!.appointment_end, "11:00:00");
    await duracion(db, null);
    assert.equal((await agendar(db, "2027-04-01", "11:00", "11:01"))!.appointment_end, "12:00:00");
    await duracion(db, 60);
  });

  await check("los ratos apartados salen con sesion, sin decir de quien son, y solo los de esos dias", async () => {
    // Beto no participo en ninguna de estas dos.
    assert.deepEqual(await como(db, BETO, () => ratos(db, "2027-01-06")), ["01-05 23:30-00:30", "01-06 00:30-01:30"]);
    assert.deepEqual(await como(db, BETO, () => ratos(db, "2027-01-20")), []);
    const { fields } = await db.query("SELECT * FROM get_booked_ranges($1, '2027-01-06')", [CORTE]);
    assert.deepEqual(fields.map(({ name }) => name), ["appointment_date", "appointment_start", "appointment_end"]);
    // La cancelada del 1 de marzo no sale.
    assert.deepEqual(await como(db, ANA, () => ratos(db, "2027-03-01")), ["03-01 10:30-11:30"]);
  });

  await check("sin sesion no se leen los ratos, y nadie llama a la funcion del disparador", async () => {
    await assert.rejects(como(db, null, () => ratos(db, "2027-01-06")), SIN_PERMISO);
    const { rows } = await db.query<{ quien: string; puede: boolean }>(
      `SELECT r AS quien, has_function_privilege(r, 'public.appointments_sin_encimarse()', 'EXECUTE') AS puede
         FROM unnest(ARRAY['anon', 'authenticated']) r`);
    assert.deepEqual(rows, [{ quien: "anon", puede: false }, { quien: "authenticated", puede: false }]);
  });

  await check("la reversion deja la funcion viva, quita lo nuevo y no toca las citas", async () => {
    await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text)");
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222200000', 'citas_sin_encimarse'), ('1', 'otra')");
    const antes = await guardadas(db);
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await guardadas(db), antes);
    const { rows } = await db.query<{ md5: string }>(
      "SELECT md5(replace(prosrc, E'\\r', '')) AS md5 FROM pg_proc WHERE proname IN ('get_booked_slots', 'get_booked_ranges', 'appointments_sin_encimarse')");
    assert.deepEqual(rows, [{ md5: "4f1c767e294e827a430c990fa98b7c73" }]);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
    await duracion(db, 30);
    await agendar(db, "2027-04-01", "10:30", "11:00", { quien: BETO });
    // Y se puede volver a aplicar aunque ya haya dos cruzadas.
    await db.exec(migracion);
  });

  console.log(`\n${checks} comprobaciones de ${NOMBRE} en verde.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
