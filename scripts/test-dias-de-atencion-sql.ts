// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261228000400_dias_de_atencion: quien da citas elige qué días atiende, una cita nueva en otro día no
// entra y lo publicado hasta hoy sigue igual. La tabla de citas y sus reglas salen de las migraciones que las crearon,
// no de una copia. Todo entra con SET ROLE. El día de cada turno se compara con el que calcula la web.
//
//   pnpm exec tsx scripts/test-dias-de-atencion-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { DIAS_DE_LA_SEMANA, diaDelTurno, REGLA_DE_DIAS } from "../apps/web/lib/citas/dias-de-atencion";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261228000400_dias_de_atencion";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, OTRA, CORTE, EN_PAUSA, NUEVA] = [1, 2, 3, 11, 12, 13].map(id) as
  [string, string, string, string, string, string];

const TODOS = DIAS_DE_LA_SEMANA.map(({ dia }) => dia as number);
const ENTRE_SEMANA = [1, 2, 3, 4, 5];
// De lunes 4 a domingo 10 de enero de 2027.
const SEMANA = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
const [VIERNES, SABADO, DOMINGO] = SEMANA.slice(4) as [string, string, string];
const NO_ATIENDE = `42501 ${REGLA_DE_DIAS}`;

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no está en la migración: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const citas = await leer("supabase/migrations/20260412000001_appointments.sql");
  const constancia = await leer("supabase/migrations/20260826285000_constancia_objetos_creados_fuera_de_banda.sql");
  const suspension = await leer("supabase/migrations/20260912120000_suspension_impide_escribir.sql");
  await db.exec(`
    -- La base de producción está en UTC; PGlite toma el huso de quien la corre.
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard; CREATE SCHEMA supabase_migrations;
    GRANT USAGE ON SCHEMA auth, vicino_guard TO anon, authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT coalesce(current_setting('prueba.suspendida', true), '') = 'si' $$;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY, creador_id uuid NOT NULL, titulo text,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    ${tramo(citas, "ALTER TABLE products_services ADD COLUMN IF NOT EXISTS allow_appointments", "INTEGER DEFAULT 60;")}
    ${tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);")}`);
  const columnas = `id, creador_id, titulo, estatus, is_hidden, allow_appointments, appointment_start_time,
    appointment_end_time, appointment_duration_minutes`;
  await db.exec(`
    -- products_services da permisos columna por columna: quien entra por la API no lee una que nadie le dio.
    REVOKE ALL ON public.products_services FROM anon, authenticated;
    GRANT SELECT (${columnas}) ON public.products_services TO anon, authenticated;
    GRANT INSERT (${columnas}), UPDATE (${columnas}) ON public.products_services TO authenticated;
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lectura ON public.products_services FOR SELECT USING (estatus = 'disponible' OR creador_id = auth.uid());
    CREATE POLICY alta ON public.products_services FOR INSERT TO authenticated WITH CHECK (creador_id = auth.uid());
    CREATE POLICY cambio ON public.products_services FOR UPDATE TO authenticated USING (creador_id = auth.uid());
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lectura ON public.appointments FOR SELECT USING (auth.uid() IN (buyer_id, seller_id));
    CREATE POLICY cambio ON public.appointments FOR UPDATE USING (auth.uid() IN (buyer_id, seller_id));
    ${tramo(constancia, 'create policy "Buyers can book appointments"', "\n      );")}
    ${tramo(suspension, 'alter policy "Buyers can book appointments"', "\n  );")}
    INSERT INTO public.profiles (id) VALUES ('${VENDE}'), ('${ANA}'), ('${OTRA}');
    INSERT INTO public.products_services (id, creador_id, titulo, estatus, allow_appointments)
      VALUES ('${CORTE}', '${VENDE}', 'Corte', 'disponible', true), ('${EN_PAUSA}', '${VENDE}', 'Peinado', 'pausado', true);`);
  // Las otras dos reglas de la fecha y la hora, tal cual. El reloj queda fijo: 22 de diciembre a las 9:00 en Puebla.
  await db.exec(await leer("supabase/migrations/20261222200000_citas_sin_encimarse.sql"));
  await db.exec(await leer("supabase/migrations/20261222220000_citas_solo_cambian_de_estado.sql"));
  await db.exec(`BEGIN; ${(await leer("supabase/migrations/20261223235000_citas_hasta_seis_meses.sql"))
    .replaceAll("now()", "'2026-12-22 09:00-06'::timestamptz")} COMMIT;`);
  return db;
}

/** Corre algo como esa persona, o como quien no tiene cuenta. Da lo que contesta fn, o el código y la regla que lo impiden. */
async function como<T>(db: PGlite, persona: string | null, fn: () => Promise<T>): Promise<T | string> {
  await db.exec(`SET ROLE ${persona ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', false)`);
  try {
    return await fn();
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    if (!code) throw error;
    return [code, message.match(/policy "([^"]+)"/)?.[1]].filter(Boolean).join(" ");
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** "si", o por qué la base la rechaza. Cada intento encuentra libre el horario. */
async function agendar(db: PGlite, fecha: string, hora = "16:00", servicio = CORTE): Promise<string> {
  await db.exec(`DELETE FROM appointments WHERE product_id = '${servicio}'`);
  return como(db, ANA, async () => {
    await db.query(
      `INSERT INTO appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
       VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`, [servicio, ANA, VENDE, fecha, hora]);
    return "si";
  });
}
const agendarVarias = async (db: PGlite, momentos: ReadonlyArray<readonly [fecha: string, hora?: string]>) => {
  const respuestas: string[] = [];
  for (const [fecha, hora] of momentos) respuestas.push(await agendar(db, fecha, hora));
  return respuestas;
};
const todaLaSemana = (db: PGlite) => agendarVarias(db, SEMANA.map((fecha) => [fecha] as const));

/** Lo que guarda quien vende: sus días y, si se dice, su horario. */
async function atiende(db: PGlite, dias: number[] | null, empieza = "09:00", termina = "18:00") {
  await db.query(
    "UPDATE products_services SET appointment_days = $1, appointment_start_time = $2, appointment_end_time = $3 WHERE id = $4",
    [dias, empieza, termina, CORTE]);
}
const diasGuardados = async (db: PGlite, publicacion = CORTE) =>
  (await db.query<{ appointment_days: number[] | null }>(
    "SELECT appointment_days FROM products_services WHERE id = $1", [publicacion])).rows[0]?.appointment_days;

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const db = await abrirBase();
  const aplicar = () => db.exec(`BEGIN; ${migracion} COMMIT;`);
  await aplicar();
  await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227001200', 'otra'), ('20261228000400', 'esta')");

  await check("lo publicado hasta hoy atiende todos los días", async () => {
    assert.equal(await diasGuardados(db), null);
    assert.deepEqual(await todaLaSemana(db), Array(7).fill("si"));
  });

  await check("de lunes a viernes, sábado y domingo no entran, y la base dice qué regla fue", async () => {
    await atiende(db, ENTRE_SEMANA);
    assert.deepEqual(await todaLaSemana(db), ["si", "si", "si", "si", "si", NO_ATIENDE, NO_ATIENDE]);
  });

  await check("cada día por separado: el 1 es lunes y el 7 es domingo", async () => {
    for (const dia of TODOS) {
      await atiende(db, [dia]);
      assert.deepEqual(await todaLaSemana(db), TODOS.map((otro) => (otro === dia ? "si" : NO_ATIENDE)), `día ${dia}`);
    }
  });

  await check("el día cambia a medianoche, en cualquier zona horaria de la base", async () => {
    await atiende(db, [5], "00:00", "23:30");
    // A las 18:00 de Puebla ya es el día siguiente en UTC.
    for (const zona of ["UTC", "America/Mexico_City", "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      await db.exec(`SET TIME ZONE '${zona}'`);
      assert.deepEqual(
        await agendarVarias(db, [[SEMANA[3]!, "22:30"], [VIERNES, "00:00"], [VIERNES, "17:00"], [VIERNES, "18:00"], [VIERNES, "22:30"], [SABADO, "00:00"]]),
        [NO_ATIENDE, "si", "si", "si", "si", NO_ATIENDE], zona);
    }
    await db.exec("SET TIME ZONE 'UTC'");
  });

  await check("si el horario pasa de medianoche, la madrugada es del día en que empezó la jornada", async () => {
    await atiende(db, [5], "20:00", "02:00");
    assert.deepEqual(
      await agendarVarias(db, [[VIERNES, "01:00"], [VIERNES, "20:00"], [VIERNES, "23:00"], [SABADO, "00:00"], [SABADO, "01:00"], [SABADO, "20:00"], [DOMINGO, "01:00"]]),
      [NO_ATIENDE, "si", "si", "si", "si", NO_ATIENDE, NO_ATIENDE]);
  });

  await check("la base y la web cuentan el mismo día en cada turno", async () => {
    const horarios = [
      { empieza: "09:00", termina: "18:00", turnos: ["09:00", "12:00", "17:00"] },
      { empieza: "20:00", termina: "02:00", turnos: ["20:00", "23:30", "00:00", "01:00"] },
      { empieza: "18:00", termina: "00:00", turnos: ["18:00", "23:00"] },
      { empieza: "23:00", termina: "01:00", turnos: ["23:00", "00:00"] },
      { empieza: null, termina: null, turnos: ["09:00", "17:00"] },
    ];
    // Fin de mes, fin de año y una semana cualquiera.
    const fechas = ["2026-12-31", "2027-01-01", "2027-02-28", "2027-03-01", ...SEMANA.slice(5)];
    for (const { empieza, termina, turnos } of horarios) {
      for (const fecha of fechas) {
        for (const hora of turnos) {
          const dia = diaDelTurno(fecha, hora, { empieza, termina });
          const caso = `${empieza} a ${termina}, ${fecha} ${hora}`;
          await db.query("UPDATE products_services SET appointment_start_time = $1, appointment_end_time = $2 WHERE id = $3", [empieza, termina, CORTE]);
          await db.query("UPDATE products_services SET appointment_days = $1 WHERE id = $2", [[dia], CORTE]);
          assert.equal(await agendar(db, fecha, hora), "si", caso);
          await db.query("UPDATE products_services SET appointment_days = $1 WHERE id = $2", [TODOS.filter((otro) => otro !== dia), CORTE]);
          assert.equal(await agendar(db, fecha, hora), NO_ATIENDE, caso);
        }
      }
    }
  });

  await check("apagar un día no toca las citas que ya estaban", async () => {
    await atiende(db, null);
    assert.equal(await agendar(db, DOMINGO), "si");
    const antes = (await db.query("SELECT * FROM appointments")).rows;
    await atiende(db, ENTRE_SEMANA);
    assert.deepEqual((await db.query("SELECT * FROM appointments")).rows, antes);
    for (const persona of [ANA, VENDE]) {
      const leidas = await como(db, persona, async () => (await db.query("SELECT status FROM appointments")).rows);
      assert.deepEqual(leidas, [{ status: "confirmed" }]);
    }
    const cambio = await como(db, ANA, async () =>
      (await db.query("UPDATE appointments SET status = 'cancelled' RETURNING status")).rows);
    assert.deepEqual(cambio, [{ status: "cancelled" }]);
    assert.equal(await agendar(db, DOMINGO), NO_ATIENDE);
  });

  await check("lo que ya se pedía para agendar se sigue pidiendo", async () => {
    await atiende(db, ENTRE_SEMANA);
    assert.equal(await agendar(db, VIERNES, "16:00", EN_PAUSA), "42501");
    await db.exec("SELECT set_config('prueba.suspendida', 'si', false)");
    assert.equal(await agendar(db, VIERNES), "42501");
    await db.exec("SELECT set_config('prueba.suspendida', '', false)");
    // El 25 de junio de 2027 es viernes y ya pasa de seis meses.
    assert.equal(await agendar(db, "2027-06-25"), "42501 Citas de hoy a 180 dias");
    assert.equal(await agendar(db, VIERNES), "si");
    const encimada = await como(db, ANA, () => db.query(
      `INSERT INTO appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
       VALUES ($1, $2, $3, $4, '16:30', '17:30')`, [CORTE, ANA, VENDE, VIERNES]));
    assert.equal(encimada, "23505");
  });

  await check("los días los elige quien publica, al publicar o después, y nadie más", async () => {
    const alta = await como(db, VENDE, async () => (await db.query(
      `INSERT INTO products_services (id, creador_id, titulo, allow_appointments, appointment_days)
       VALUES ($1, $2, 'Clase', true, '{6,7}') RETURNING appointment_days`, [NUEVA, VENDE])).rows);
    assert.deepEqual(alta, [{ appointment_days: [6, 7] }]);
    const cambiar = (persona: string | null) => como(db, persona, async () => (await db.query(
      "UPDATE products_services SET appointment_days = '{1}' WHERE id = $1 RETURNING appointment_days", [NUEVA])).rows);
    assert.deepEqual(await cambiar(VENDE), [{ appointment_days: [1] }]);
    assert.deepEqual(await cambiar(OTRA), []);
    assert.equal(await cambiar(null), "42501");
    assert.deepEqual(await diasGuardados(db, NUEVA), [1]);
    // Quien tiene cuenta los lee: la ficha los dice. Sin cuenta no hay ficha.
    const leer = (persona: string | null) => como(db, persona, async () =>
      (await db.query("SELECT appointment_days FROM products_services WHERE id = $1", [NUEVA])).rows);
    assert.deepEqual(await leer(OTRA), [{ appointment_days: [1] }]);
    assert.equal(await leer(null), "42501");
  });

  await check("solo se guardan días que existen, y al menos uno", async () => {
    const guardar = (valor: string | null) => como(db, VENDE, async () => {
      await db.query("UPDATE products_services SET appointment_days = $1 WHERE id = $2", [valor, NUEVA]);
      return "si";
    });
    for (const bien of [null, "{7}", "{1,2,3,4,5}", "{1,2,3,4,5,6,7}"]) assert.equal(await guardar(bien), "si", String(bien));
    for (const mal of ["{}", "{0}", "{8}", "{1,NULL}", "{NULL}", "{-1}", "{1,1,1,1,1,1,1,1}", "{{1,2},{3,4}}"]) {
      assert.equal(await guardar(mal), "23514", mal);
    }
  });

  await check("se puede aplicar otra vez: conserva los días y deja la regla exacta", async () => {
    await atiende(db, ENTRE_SEMANA);
    await db.exec(`ALTER POLICY "${REGLA_DE_DIAS}" ON public.appointments WITH CHECK (true)`);
    assert.equal(await agendar(db, DOMINGO), "si");
    await aplicar();
    assert.deepEqual(await diasGuardados(db), ENTRE_SEMANA);
    assert.deepEqual(await todaLaSemana(db), ["si", "si", "si", "si", "si", NO_ATIENDE, NO_ATIENDE]);
  });

  await check("si ese nombre ya lo tiene una regla que no restringe, se detiene sin cambiar nada", async () => {
    const otra = await abrirBase();
    await otra.exec(`CREATE POLICY "${REGLA_DE_DIAS}" ON public.appointments FOR INSERT TO authenticated WITH CHECK (false)`);
    await assert.rejects(otra.exec(`BEGIN; ${migracion} COMMIT;`), /no se aplica nada/i);
    await otra.exec("ROLLBACK");
    const { rows } = await otra.query("SELECT 1 FROM information_schema.columns WHERE column_name = 'appointment_days'");
    assert.deepEqual(rows, []);
    await otra.close();
  });

  await check("la reversión quita la regla y guarda los días; se puede correr dos veces y volver a aplicar", async () => {
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await todaLaSemana(db), Array(7).fill("si"));
    assert.deepEqual(await diasGuardados(db), ENTRE_SEMANA);
    assert.equal(await agendar(db, VIERNES, "16:00", EN_PAUSA), "42501");
    const { rows } = await db.query("SELECT version FROM supabase_migrations.schema_migrations");
    assert.deepEqual(rows, [{ version: "20261227001200" }]);
    await aplicar();
    assert.equal(await agendar(db, DOMINGO), NO_ATIENDE);
  });

  await db.close();
  console.log(`OK: ${checks} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
