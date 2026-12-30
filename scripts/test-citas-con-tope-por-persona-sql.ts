// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231007600_citas_con_tope_por_persona: hasta 20 citas por hora y persona, hasta 30 por venir con cada vendedor, y
// una cita nueva nace confirmada diga lo que diga quien la manda, y despues sus dos personas solo la pueden cancelar. `bookings` deja de recibir altas desde la app.
//
// La tabla sale de la migracion que la creo. Aqui no estan sus otras reglas (horario, dias): tienen su propia prueba. PGlite es
// una sola conexion: que dos citas a la vez se cuenten una detras de otra no se prueba aqui.
//
//   pnpm exec tsx scripts/test-citas-con-tope-por-persona-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261231007600_citas_con_tope_por_persona";
const POR_HORA = 20;
const POR_VENIR = 30;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, OTRA_VENDE, ANA, BETO] = [id(1), id(2), id(3), id(4)];
const [CORTE, TINTE] = [id(11), id(12)];

async function abrirBase() {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  const desde = citas.indexOf("CREATE TABLE IF NOT EXISTS appointments (");
  const hasta = citas.indexOf("\n);", desde);
  assert.ok(desde >= 0 && hasta > desde, "no esta la tabla en su migracion");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid);
    CREATE TABLE public.bookings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), fecha date, hora_inicio time, hora_fin time,
      duracion integer, estatus text, notas text, updated_at timestamptz);
    -- Como en produccion (20260827130000): alta, y solo estas columnas al cambiar.
    REVOKE ALL ON public.bookings FROM anon, authenticated;
    GRANT SELECT ON public.bookings TO anon, authenticated;
    GRANT INSERT ON public.bookings TO authenticated;
    GRANT UPDATE (fecha, hora_inicio, hora_fin, duracion, estatus, notas, updated_at) ON public.bookings TO authenticated;
    INSERT INTO public.profiles VALUES ('${VENDE}'), ('${OTRA_VENDE}'), ('${ANA}'), ('${BETO}');
    INSERT INTO public.products_services VALUES ('${CORTE}', '${VENDE}'), ('${TINTE}', '${OTRA_VENDE}');`);
  await db.exec(citas.slice(desde, hasta + 3).replace(/,\n\s*UNIQUE\([^)]*\)/, ""));
  await db.exec("ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS reminder_1d_sent boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS reminder_1h_sent boolean NOT NULL DEFAULT false");
  return db;
}

type Cita = { status: string; created_at: Date; reminder_1d_sent: boolean; reminder_1h_sent: boolean };

async function main() {
  const db = await abrirBase();
  let pasan = 0;
  const como = async <T>(quien: string | null, fn: () => Promise<T>): Promise<T> => {
    await db.exec(quien ? `SET ROLE authenticated; SET request.jwt.claim.sub = '${quien}';` : "SET ROLE service_role; SET request.jwt.claim.sub = '';");
    try { return await fn(); } finally { await db.exec("RESET ROLE; RESET request.jwt.claim.sub;"); }
  };
  const agenda = (quien: string, dia: number, { producto = CORTE, extra = {} as Record<string, unknown>, sesion = quien as string | null } = {}) => {
    const fila: Record<string, unknown> = {
      product_id: producto, buyer_id: quien, seller_id: producto === CORTE ? VENDE : OTRA_VENDE,
      appointment_date: new Date(Date.now() + dia * 86_400_000).toISOString().slice(0, 10),
      appointment_start: "10:00", appointment_end: "11:00", ...extra,
    };
    const columnas = Object.keys(fila);
    return como(sesion, async () => (await db.query<Cita>(
      `INSERT INTO public.appointments (${columnas.join(", ")}) VALUES (${columnas.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
      Object.values(fila))).rows[0]!);
  };
  const noAgenda = (codigo: string, dice: RegExp, ...datos: Parameters<typeof agenda>) =>
    assert.rejects(agenda(...datos), (e: { code?: string; message: string }) => e.code === codigo && dice.test(e.message));
  /** Como si las de esta persona fueran de hace dos horas. */
  const pasaElRato = () => db.exec("UPDATE public.appointments SET created_at = now() - interval '2 hours'");
  /** Agenda `cuantas`, un dia tras otro, sin que el tope por hora se meta. */
  const agendaVarias = async (quien: string, cuantas: number) => {
    for (let n = 0; n < cuantas; n++) {
      if (n && n % POR_HORA === 0) await pasaElRato();
      await agenda(quien, 2 + n);
    }
  };
  const permisosDeBookings = async () => (await db.query(
    "SELECT grantee, privilege_type, column_name FROM information_schema.column_privileges WHERE table_name = 'bookings' AND grantee IN ('anon', 'authenticated') ORDER BY 1, 2, 3")).rows;
  const prueba = async (nombre: string, fn: () => Promise<void>) => {
    await fn();
    await db.exec("DELETE FROM public.appointments");
    pasan++;
    console.log(`PASA ${nombre}`);
  };

  try {
    await prueba("antes no habia tope y el estado lo ponia quien agendaba", async () => {
      for (let dia = 2; dia < 2 + POR_HORA + 2; dia++) await agenda(ANA, dia);
      assert.equal((await agenda(BETO, 30, { extra: { status: "completed" } })).status, "completed");
    });

    const antes = await permisosDeBookings();
    const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
    const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
    const aplica = () => db.exec(`BEGIN;\n${migracion}\nCOMMIT;`);
    await prueba("se aplica, y otra vez encima", async () => {
      assert.doesNotMatch(migracion, /delete|drop|truncate/i);
      await aplica();
      await aplica();
    });

    await prueba("una cita nueva nace confirmada, de ahora y sin recordatorios mandados", async () => {
      const cita = await agenda(ANA, 2, { extra: { status: "completed", created_at: "2020-01-01", reminder_1d_sent: true, reminder_1h_sent: true } });
      assert.equal(cita.status, "confirmed");
      assert.ok(Date.now() - cita.created_at.getTime() < 60_000);
      assert.deepEqual([cita.reminder_1d_sent, cita.reminder_1h_sent], [false, false]);
    });

    await prueba(`entran ${POR_HORA} en una hora, aunque se cancelen; la siguiente no, y la cuenta es de cada quien`, async () => {
      for (let dia = 2; dia < 2 + POR_HORA; dia++) await agenda(ANA, dia);
      await db.exec("UPDATE public.appointments SET status = 'cancelled'");
      await noAgenda("PT429", /muchas citas seguidas/, ANA, 40);
      await agenda(BETO, 40);
      await pasaElRato();
      await agenda(ANA, 41);
    });

    await prueba(`con ${POR_VENIR} por venir con un vendedor no entra otra con el, y con otro si`, async () => {
      await agendaVarias(ANA, POR_VENIR);
      await pasaElRato();
      await noAgenda("PT429", /30 citas por venir/, ANA, 40);
      await agenda(ANA, 40, { producto: TINTE });
      await db.exec("UPDATE public.appointments SET status = 'cancelled' WHERE id = (SELECT id FROM public.appointments WHERE status = 'confirmed' LIMIT 1)");
      await agenda(ANA, 41);
    });

    await prueba("las que ya pasaron no ocupan lugar", async () => {
      await agendaVarias(ANA, POR_VENIR);
      await db.exec("UPDATE public.appointments SET created_at = now() - interval '40 days', appointment_date = appointment_date - 40");
      await agenda(ANA, 2);
    });

    await prueba("la nota llega a 2,000 letras y no pasa de ahi", async () => {
      await agenda(ANA, 2, { extra: { notes: "ñ".repeat(2000) } });
      await noAgenda("22023", /muy larga/, ANA, 3, { extra: { notes: "a".repeat(2001) } });
    });

    await prueba("lo que escribe el servidor, sin sesion, no se cuenta ni se cambia", async () => {
      for (let dia = 2; dia < 2 + POR_HORA + 2; dia++) await agenda(ANA, dia, { sesion: null, extra: { status: "completed" } });
      const { rows } = await db.query<Cita>("SELECT * FROM public.appointments WHERE status = 'completed'");
      assert.equal(rows.length, POR_HORA + 2);
    });

    await prueba("sus dos personas solo la cancelan; el servidor anota sus recordatorios", async () => {
      await agenda(ANA, 2);
      const cambia = (quien: string | null, que: string) => como(quien, () => db.query<Cita>(`UPDATE public.appointments SET ${que} RETURNING *`));
      for (const quien of [ANA, VENDE]) {
        for (const que of ["status = 'completed'", "reminder_1d_sent = true", "reminder_1h_sent = true", "notes = 'otra'", "id = gen_random_uuid()", "created_at = now() - interval '1 day'"]) {
          await assert.rejects(cambia(quien, que), /solo se puede cancelar/, que);
        }
      }
      assert.equal((await cambia(null, "reminder_1d_sent = true")).rows[0]!.reminder_1d_sent, true);
      assert.equal((await cambia(VENDE, "status = 'cancelled'")).rows[0]!.status, "cancelled");
    });

    await prueba("desde la app nadie escribe en bookings, y la funcion no se puede llamar", async () => {
      await assert.rejects(como(ANA, () => db.query("INSERT INTO public.bookings DEFAULT VALUES")), /permission denied/);
      await assert.rejects(como(ANA, () => db.query("UPDATE public.bookings SET notas = 'x'")), /permission denied/);
      await assert.rejects(como(ANA, () => db.query("SELECT public.appointments_con_tope()")), /permission denied/);
    });

    await prueba("el regreso quita el tope, se puede repetir y la migracion vuelve a entrar", async () => {
      await db.exec(reversion);
      await db.exec(reversion);
      assert.deepEqual(await permisosDeBookings(), antes);
      for (let dia = 2; dia < 2 + POR_HORA + 1; dia++) await agenda(ANA, dia);
      await db.exec("DELETE FROM public.appointments");
      await aplica();
      for (let dia = 2; dia < 2 + POR_HORA; dia++) await agenda(ANA, dia);
      await noAgenda("PT429", /muchas citas seguidas/, ANA, 40);
    });
  } finally {
    await db.close();
  }
  console.log(`${pasan} de ${pasan} pasan`);
}

void main();
