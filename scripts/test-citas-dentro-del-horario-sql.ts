// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261228000900_citas_dentro_del_horario: una cita nueva cae dentro del horario de la publicación, también si
// pasa de medianoche, y dura lo que su turno. Los turnos salen de la misma función que usa la hoja de agendar, y la base
// acepta todos. La tabla de citas y sus reglas salen de las migraciones que las crearon, no de una copia. Todo entra con
// SET ROLE.
//
//   pnpm exec tsx scripts/test-citas-dentro-del-horario-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { REGLA_DE_DIAS } from "../apps/web/lib/citas/dias-de-atencion";
import { REGLA_DE_HORARIO, turnosDeLaJornada, type HorarioDeCitas } from "../apps/web/lib/citas/turnos";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261228000900_citas_dentro_del_horario";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, CORTE, EN_PAUSA] = [1, 2, 11, 12].map(id) as [string, string, string, string];

// El 8 de enero de 2027 es viernes.
const VIERNES = "2027-01-08";
const SABADO = "2027-01-09";
const NO_CABE = `42501 ${REGLA_DE_HORARIO}`;

/** «si» a cada hora que cabe; a las demás, la regla que lo impide. */
const cabe = (respuestas: Record<string, boolean>) =>
  Object.fromEntries(Object.entries(respuestas).map(([hora, si]) => [hora, si ? "si" : NO_CABE]));

const enMinutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));
/** 1500 es la 1:00: da la vuelta a medianoche. */
const aHora = (minutos: number) => {
  const delDia = ((minutos % 1440) + 1440) % 1440;
  return `${String(Math.floor(delDia / 60)).padStart(2, "0")}:${String(delDia % 60).padStart(2, "0")}`;
};

const horario = (abre: string | null, cierra: string | null, minutos: number | null = 60): HorarioDeCitas =>
  ({ appointment_start_time: abre, appointment_end_time: cierra, appointment_duration_minutes: minutos });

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
      id uuid PRIMARY KEY, creador_id uuid NOT NULL,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    ${tramo(citas, "ALTER TABLE products_services ADD COLUMN IF NOT EXISTS allow_appointments", "INTEGER DEFAULT 60;")}
    ${tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);")}`);
  const columnas = `id, creador_id, estatus, is_hidden, allow_appointments, appointment_start_time, appointment_end_time,
    appointment_duration_minutes`;
  await db.exec(`
    -- products_services da permisos columna por columna: quien entra por la API no lee una que nadie le dio.
    REVOKE ALL ON public.products_services FROM anon, authenticated;
    GRANT SELECT (${columnas}), UPDATE (${columnas}) ON public.products_services TO authenticated;
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lectura ON public.products_services FOR SELECT USING (estatus = 'disponible' OR creador_id = auth.uid());
    CREATE POLICY cambio ON public.products_services FOR UPDATE TO authenticated USING (creador_id = auth.uid());
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lectura ON public.appointments FOR SELECT USING (auth.uid() IN (buyer_id, seller_id));
    CREATE POLICY cambio ON public.appointments FOR UPDATE USING (auth.uid() IN (buyer_id, seller_id));
    ${tramo(constancia, 'create policy "Buyers can book appointments"', "\n      );")}
    ${tramo(suspension, 'alter policy "Buyers can book appointments"', "\n  );")}
    INSERT INTO public.profiles (id) VALUES ('${VENDE}'), ('${ANA}');
    INSERT INTO public.products_services (id, creador_id, estatus, allow_appointments)
      VALUES ('${CORTE}', '${VENDE}', 'disponible', true), ('${EN_PAUSA}', '${VENDE}', 'pausado', true);`);
  // Las otras reglas de la fecha y la hora, tal cual. El reloj queda fijo: 22 de diciembre a las 9:00 en Puebla.
  await db.exec(await leer("supabase/migrations/20261222200000_citas_sin_encimarse.sql"));
  await db.exec(await leer("supabase/migrations/20261222220000_citas_solo_cambian_de_estado.sql"));
  await db.exec(`BEGIN; ${(await leer("supabase/migrations/20261223235000_citas_hasta_seis_meses.sql"))
    .replaceAll("now()", "'2026-12-22 09:00-06'::timestamptz")} COMMIT;`);
  await db.exec(`BEGIN; ${await leer("supabase/migrations/20261228000400_dias_de_atencion.sql")} COMMIT;`);
  return db;
}

/** Corre algo como esa persona. Da lo que contesta fn, o el código y la regla que lo impiden. */
async function como<T>(db: PGlite, persona: string, fn: () => Promise<T>): Promise<T | string> {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${persona}', false)`);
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

interface Cita { fecha: string; start: string; end: string }

/** Aparta de una vez, como Ana y con la agenda libre. «si», o por qué la base no las acepta. */
async function apartar(db: PGlite, citas: readonly Cita[], servicio = CORTE): Promise<string> {
  await db.exec("DELETE FROM appointments");
  return como(db, ANA, async () => {
    await db.query(
      `INSERT INTO appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
       SELECT $1, $2, $3, c.fecha, c.empieza, c.termina FROM unnest($4::date[], $5::time[], $6::time[]) AS c(fecha, empieza, termina)`,
      [servicio, ANA, VENDE, citas.map(({ fecha }) => fecha), citas.map(({ start }) => start), citas.map(({ end }) => end)]);
    return "si";
  });
}
const agendar = (db: PGlite, fecha: string, start: string, servicio?: string) =>
  apartar(db, [{ fecha, start, end: aHora(enMinutos(start) + 60) }], servicio);

/** Qué contesta la base a cada una de esas horas, en viernes. */
async function aEsasHoras(db: PGlite, horas: readonly string[]) {
  const respuestas: Record<string, string> = {};
  for (const hora of horas) respuestas[hora] = await agendar(db, VIERNES, hora);
  return respuestas;
}
const guardadas = async (db: PGlite) =>
  (await db.query<{ cita: string }>(
    `SELECT concat_ws(' ', appointment_date, to_char(appointment_start, 'HH24:MI'), to_char(appointment_end, 'HH24:MI')) AS cita
       FROM appointments ORDER BY appointment_date, appointment_start`)).rows.map(({ cita }) => cita);

/** Lo que guarda quien vende: su horario, lo que dura cada cita y, si se dice, sus días. */
const atiende = (db: PGlite, { appointment_start_time, appointment_end_time, appointment_duration_minutes }: HorarioDeCitas, dias: number[] | null = null) =>
  db.query(
    `UPDATE products_services SET appointment_start_time = $1, appointment_end_time = $2, appointment_duration_minutes = $3,
       appointment_days = $4 WHERE id = $5`,
    [appointment_start_time, appointment_end_time, appointment_duration_minutes, dias, CORTE]);

const reglas = async (db: PGlite) => (await db.query<{ policyname: string; with_check: string | null }>(
  "SELECT policyname, permissive, roles, cmd, qual, with_check FROM pg_policies WHERE tablename = 'appointments' ORDER BY policyname")).rows;
const laRegla = async (db: PGlite) => {
  const regla = (await reglas(db)).find(({ policyname }) => policyname === REGLA_DE_HORARIO)?.with_check;
  assert.ok(regla, "la base no tiene la regla del horario");
  return regla;
};

/** Las duraciones que deja elegir el formulario de publicar. */
async function duracionesDelFormulario(): Promise<number[]> {
  const formulario = await leer("apps/web/app/(marketplace)/vender/product-form.tsx");
  const lista = tramo(formulario, '<select name="appointment_duration_minutes"', "</select>");
  return [...lista.matchAll(/<option value="(\d+)">/g)].map(([, minutos]) => Number(minutos));
}

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const DURACIONES = await duracionesDelFormulario();
  assert.ok(DURACIONES.length >= 10, "no se leyeron las duraciones del formulario");
  const db = await abrirBase();
  const deAntes = await reglas(db);
  const aplicar = () => db.exec(`BEGIN; ${migracion} COMMIT;`);
  await aplicar();
  await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261228000400', 'otra'), ('20261228000900', 'esta')");

  await check("entran todos los turnos que ofrece la hoja, y cada cita dura lo que su turno", async () => {
    const horarios: ReadonlyArray<readonly [abre: string | null, cierra: string | null]> = [
      ["09:00", "18:00"], [null, null], [null, "12:00"], ["15:00", null], ["00:00", "23:30"],
      // Que ninguna duración divide exacto.
      ["10:15", "13:05"],
      // Cierra a medianoche, escrita de las dos maneras.
      ["18:00", "00:00"], ["13:00", "24:00"], ["00:00", "24:00"],
      // Pasa de medianoche.
      ["20:00", "02:00"], ["23:30", "00:30"], ["22:00", "21:30"], ["24:00", "02:00"],
      // Con segundos: la hoja no los mira.
      ["09:00:45", "17:30:20"],
    ];
    let ofrecidos = 0;
    for (const [abre, cierra] of horarios) {
      for (const minutos of [...DURACIONES, 7, 1440, null]) {
        const suyo = horario(abre, cierra, minutos);
        const turnos = turnosDeLaJornada(VIERNES, suyo);
        const caso = `de ${abre} a ${cierra}, citas de ${minutos}`;
        await atiende(db, suyo);
        assert.equal(await apartar(db, turnos), "si", caso);
        assert.deepEqual(await guardadas(db), turnos.map(({ fecha, start, end }) => `${fecha} ${start} ${end}`), caso);
        ofrecidos += turnos.length;
      }
    }
    assert.ok(ofrecidos > 5_000, `solo se probaron ${ofrecidos} turnos`);
  });

  await check("en cada horario y duración que deja elegir el formulario, caben los que ofrece la hoja y ni un minuto más", async () => {
    const MEDIAS = Array.from({ length: 48 }, (_, i) => aHora(i * 30));
    const publicaciones = MEDIAS.flatMap((abre) => MEDIAS.flatMap((cierra) => DURACIONES.map((dura) => ({ abre, cierra, dura }))));
    const intentos = publicaciones.flatMap(({ abre, cierra, dura }, n) => {
      const turnos = turnosDeLaJornada(VIERNES, horario(abre, cierra, dura));
      const cabenOno: Array<[hora: string, cabe: boolean]> = turnos.length === 0
        ? [[abre, false], ["00:00", false], ["12:00", false]]
        : [[turnos[0]!.start, true], [turnos[turnos.length - 1]!.start, true],
          [aHora(enMinutos(abre) - 1), false], [aHora(enMinutos(cierra) - dura + 1), false]];
      return cabenOno.map(([hora, debe]) => ({ n, hora, termina: aHora(enMinutos(hora) + dura), debe }));
    });
    await db.query(
      `INSERT INTO products_services (id, creador_id, allow_appointments, appointment_start_time, appointment_end_time, appointment_duration_minutes)
       SELECT ('10000000-0000-4000-8000-' || lpad((n - 1)::text, 12, '0'))::uuid, $1, true, abre, cierra, dura
         FROM unnest($2::time[], $3::time[], $4::int[]) WITH ORDINALITY AS p(abre, cierra, dura, n)`,
      [VENDE, publicaciones.map(({ abre }) => abre), publicaciones.map(({ cierra }) => cierra), publicaciones.map(({ dura }) => dura)]);
    // La regla tal como quedó en la base, contra todos a la vez.
    const { rows } = await db.query<{ n: number; hora: string }>(
      `SELECT n, appointment_start::text AS hora FROM (
         SELECT n, debe, appointment_start, appointment_end,
                ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid AS product_id
           FROM unnest($1::int[], $2::time[], $3::time[], $4::boolean[]) AS t(n, appointment_start, appointment_end, debe)) appointments
        WHERE (${await laRegla(db)}) IS DISTINCT FROM debe LIMIT 5`,
      [intentos.map(({ n }) => n), intentos.map(({ hora }) => hora), intentos.map(({ termina }) => termina), intentos.map(({ debe }) => debe)]);
    assert.deepEqual(rows.map(({ n, hora }) => ({ ...publicaciones[n], hora })), []);
    assert.ok(intentos.filter(({ debe }) => debe).length > 40_000);
    await db.exec("DELETE FROM products_services WHERE id::text LIKE '1%'");
  });

  await check("antes de abrir no; la última termina justo al cierre", async () => {
    await atiende(db, horario("09:00", "18:00"));
    const horas = { "00:00": false, "08:59": false, "09:00": true, "13:30": true, "17:00": true, "17:01": false, "18:00": false, "23:00": false };
    assert.deepEqual(await aEsasHoras(db, Object.keys(horas)), cabe(horas));
    assert.equal(await agendar(db, VIERNES, "17:00:01"), NO_CABE, "ni un segundo después");
    await atiende(db, horario("09:00:45", "17:30:20"));
    assert.deepEqual([await agendar(db, VIERNES, "16:30"), await agendar(db, VIERNES, "16:30:10")], ["si", NO_CABE], "el horario cuenta hasta el minuto");
  });

  await check("si pasa de medianoche, la madrugada es de la jornada que empezó la noche anterior", async () => {
    await atiende(db, horario("20:00", "02:00"));
    const horas = { "00:00": true, "01:00": true, "01:01": false, "02:00": false, "12:00": false, "19:59": false, "20:00": true, "23:30": true };
    assert.deepEqual(await aEsasHoras(db, Object.keys(horas)), cabe(horas));
  });

  await check("si cierra a medianoche, la última empieza antes; las 24:00 son las 0:00 del día siguiente", async () => {
    for (const cierra of ["00:00", "24:00"]) {
      await atiende(db, horario("18:00", cierra));
      const horas = { "00:00": false, "17:59": false, "18:00": true, "23:00": true, "23:01": false };
      assert.deepEqual(await aEsasHoras(db, Object.keys(horas)), cabe(horas), cierra);
    }
    await atiende(db, horario("20:00", "02:00"));
    assert.deepEqual([await agendar(db, VIERNES, "24:00"), await agendar(db, SABADO, "00:00")], [NO_CABE, "si"]);
  });

  await check("con el horario sin llenar no hay ninguna hora que apartar", async () => {
    for (const [abre, cierra] of [["00:00", "00:00"], ["09:00", "09:00"], ["24:00", "24:00"], ["09:00:10", "09:00:50"], [null, "09:00"]] as const) {
      const suyo = horario(abre, cierra, 30);
      await atiende(db, suyo);
      assert.deepEqual(turnosDeLaJornada(VIERNES, suyo), []);
      const horas = { "00:00": false, "09:00": false, "12:00": false, "23:30": false };
      assert.deepEqual(await aEsasHoras(db, Object.keys(horas)), cabe(horas), `${abre} a ${cierra}`);
    }
  });

  await check("dura lo que su turno, diga lo que diga quien agenda", async () => {
    await atiende(db, horario("09:00", "18:00", 90));
    assert.equal(await apartar(db, [{ fecha: VIERNES, start: "10:00", end: "10:05" }]), "si");
    assert.deepEqual(await guardadas(db), [`${VIERNES} 10:00 11:30`]);
    // Esa hora la pone un disparador. La regla la comprueba también por su cuenta.
    await db.exec("ALTER TABLE appointments DISABLE TRIGGER appointments_sin_encimarse_trg");
    const hasta = async (end: string) => apartar(db, [{ fecha: VIERNES, start: "10:00", end }]);
    assert.deepEqual([await hasta("11:30"), await hasta("11:00"), await hasta("17:00")], ["si", NO_CABE, NO_CABE]);
    await atiende(db, horario("20:00", "02:00", 90));
    assert.equal(await apartar(db, [{ fecha: VIERNES, start: "23:00", end: "00:30" }]), "si");
    await db.exec("ALTER TABLE appointments ENABLE TRIGGER appointments_sin_encimarse_trg");
  });

  await check("cuenta junto con los días: si no caben ni la hora ni el día, la base dice la hora", async () => {
    await atiende(db, horario("20:00", "02:00"), [5]);
    assert.deepEqual(
      [await agendar(db, VIERNES, "20:00"), await agendar(db, SABADO, "01:00"), await agendar(db, VIERNES, "01:00"), await agendar(db, SABADO, "12:00")],
      ["si", "si", `42501 ${REGLA_DE_DIAS}`, NO_CABE]);
  });

  await check("cambiar el horario no toca las citas que ya estaban", async () => {
    await atiende(db, horario("09:00", "18:00"));
    assert.equal(await agendar(db, VIERNES, "16:00"), "si");
    const antes = await guardadas(db);
    await atiende(db, horario("09:00", "12:00"));
    assert.deepEqual(await guardadas(db), antes);
    for (const [persona, estado] of [[VENDE, "confirmed"], [ANA, "cancelled"]] as const) {
      const cambio = await como(db, persona, async () =>
        (await db.query("UPDATE appointments SET status = $1 RETURNING status", [estado])).rows);
      assert.deepEqual(cambio, [{ status: estado }]);
    }
    assert.equal(await agendar(db, VIERNES, "16:00"), NO_CABE, "una nueva ya va con el horario de ahora");
  });

  await check("lo que ya se pedía para agendar se sigue pidiendo", async () => {
    await atiende(db, horario("09:00", "18:00"));
    assert.equal(await agendar(db, VIERNES, "16:00", EN_PAUSA), "42501");
    await db.exec("SELECT set_config('prueba.suspendida', 'si', false)");
    assert.equal(await agendar(db, VIERNES, "16:00"), "42501");
    await db.exec("SELECT set_config('prueba.suspendida', '', false)");
    assert.equal(await agendar(db, "2027-06-25", "16:00"), "42501 Citas de hoy a 180 dias");
    const juntas = ["16:00", "16:30"].map((start) => ({ fecha: VIERNES, start, end: "17:00" }));
    assert.equal(await apartar(db, juntas), "23505", "dos que se enciman");
    assert.equal(await agendar(db, VIERNES, "16:00"), "si");
  });

  const exacta = await laRegla(db);
  await check("se puede aplicar otra vez, y deja la regla exacta", async () => {
    await db.exec(`ALTER POLICY "${REGLA_DE_HORARIO}" ON public.appointments WITH CHECK (false)`);
    await aplicar();
    assert.equal(await laRegla(db), exacta);
    assert.deepEqual([await agendar(db, VIERNES, "09:00"), await agendar(db, VIERNES, "08:00")], ["si", NO_CABE]);
  });

  await check("si ese nombre ya lo tiene una regla que no restringe, se detiene sin cambiar nada", async () => {
    const otra = await abrirBase();
    await otra.exec(`CREATE POLICY "${REGLA_DE_HORARIO}" ON public.appointments FOR INSERT TO authenticated WITH CHECK (false)`);
    const antes = await reglas(otra);
    await assert.rejects(otra.exec(`BEGIN; ${migracion} COMMIT;`), /no se aplica nada/i);
    await otra.exec("ROLLBACK");
    assert.deepEqual(await reglas(otra), antes);
    await otra.close();
  });

  await check("la reversión quita solo esta regla; se puede correr dos veces y volver a aplicar", async () => {
    await db.exec(reversion);
    await db.exec(reversion);
    assert.deepEqual(await reglas(db), deAntes);
    const { rows } = await db.query("SELECT version FROM supabase_migrations.schema_migrations");
    assert.deepEqual(rows, [{ version: "20261228000400" }]);
    await aplicar();
    assert.equal(await laRegla(db), exacta);
  });

  await db.close();
  console.log(`OK: ${checks} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
