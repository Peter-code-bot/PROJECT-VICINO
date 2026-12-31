/** Dos personas confirman la misma cita a la vez (20261222200000), y una cita que cambian las dos a la vez (20261222220000).
 * Manda lo que entró primero: la segunda espera su turno y, cuando le toca, ya ve lo que hizo la primera.
 *
 * Corre en un PostgreSQL de verdad, porque PGlite tiene una sola conexión. Con un servidor encendido, una base vacía y
 * las variables PG* puestas:
 *   pnpm exec tsx scripts/test-citas-dos-conexiones.ts */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Conexion, correrGuion } from "./lib/conexion-psql";

const MIGRACIONES = fileURLToPath(new URL("../supabase/migrations/", import.meta.url));
const migracion = async (nombre: string) => (await readFile(path.join(MIGRACIONES, `${nombre}.sql`), "utf8")).replace(/\r\n/g, "\n");
const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no está en la migración: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, BETO, CORTE, TINTE] = [1, 2, 3, 11, 12].map(id) as [string, string, string, string, string];
/** Ocho personas más, para cuando todas quieren la misma hora. */
const MUCHAS = Array.from({ length: 8 }, (_, n) => id(20 + n));
/** Dentro de dos semanas: la base solo acepta citas de hoy a 180 días. */
const DIA = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);

/** La tabla de citas y sus reglas salen de las migraciones que las crearon, no de una copia. */
async function guionDeLaBase(): Promise<string> {
  const citas = await migracion("20260412000001_appointments");
  const suspension = await migracion("20260912120000_suspension_impide_escribir");
  const constancia = await migracion("20260826285000_constancia_objetos_creados_fuera_de_banda");
  const hueco = await migracion("20260826140000_appointments_slot_reuse_and_notify");
  // Los roles son del servidor entero, y otra prueba pudo crearlos ya.
  const rol = (nombre: string, como = "") =>
    `DO $rol$ BEGIN IF to_regrole('${nombre}') IS NULL THEN CREATE ROLE ${nombre} ${como}; END IF; END $rol$;`;
  return `
    ${rol("anon")} ${rol("authenticated")} ${rol("service_role", "BYPASSRLS")}
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard;
    GRANT USAGE ON SCHEMA auth, vicino_guard TO anon, authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.products_services (
      id uuid PRIMARY KEY, creador_id uuid NOT NULL,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    ${tramo(citas, "ALTER TABLE products_services ADD COLUMN IF NOT EXISTS allow_appointments", "INTEGER DEFAULT 60;")}
    ${tramo(citas, "CREATE TABLE IF NOT EXISTS appointments (", "\n);").replace(/,\n\s*UNIQUE\([^)]*\)/, "")}
    ${tramo(hueco, "CREATE UNIQUE INDEX IF NOT EXISTS appointments_slot_activo_uniq", "WHERE status <> 'cancelled';")}
    ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lectura ON public.appointments FOR SELECT USING (auth.uid() IN (buyer_id, seller_id));
    CREATE POLICY cambio ON public.appointments FOR UPDATE USING (auth.uid() IN (buyer_id, seller_id));
    ${tramo(constancia, 'create policy "Buyers can book appointments"', "\n      );")}
    ${tramo(suspension, 'alter policy "Buyers can book appointments"', "\n  );")}
    ${await migracion("20261222200000_citas_sin_encimarse")}
    ${await migracion("20261222220000_citas_solo_cambian_de_estado")}
    BEGIN; ${await migracion("20261223235000_citas_hasta_seis_meses")} COMMIT;
    BEGIN; ${await migracion("20261228000400_dias_de_atencion")} COMMIT;
    BEGIN; ${await migracion("20261228000900_citas_dentro_del_horario")} COMMIT;
    INSERT INTO public.profiles (id) VALUES ${[VENDE, ANA, BETO, ...MUCHAS].map((quien) => `('${quien}')`).join(", ")};
    INSERT INTO public.products_services (id, creador_id, allow_appointments) VALUES ('${CORTE}', '${VENDE}', true), ('${TINTE}', '${VENDE}', true);`;
}

let vigia: Conexion;
let una: Conexion;
let otra: Conexion;
before(async () => {
  correrGuion(await guionDeLaBase());
  [vigia, una, otra] = [new Conexion("vigia"), new Conexion("una"), new Conexion("otra")];
});
after(() => [vigia, una, otra].forEach((conexion) => conexion?.cerrar()));

/** Lo que pide la app: en su propia transacción y con la sesión de la persona. */
async function como(conexion: Conexion, quien: string, sql: string, valores: unknown[]): Promise<void> {
  await conexion.exec("begin");
  try {
    await conexion.exec("set local role authenticated");
    await conexion.query("select set_config('request.jwt.claim.sub', $1, true)", [quien]);
    await conexion.query(sql, valores);
    await conexion.exec("commit");
  } catch (error) {
    await conexion.exec("rollback");
    throw error;
  }
}

/** La misma escritura que hace «Confirmar» en appointment-scheduler.tsx, con citas de una hora. */
function confirmar(conexion: Conexion, quien: string, hora: string, { que = CORTE } = {}): Promise<void> {
  const [h, m] = hora.split(":");
  return como(conexion, quien,
    `insert into public.appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
     values ($1, $2, $3, $4, $5, $6)`, [que, quien, VENDE, DIA, hora, `${Number(h) + 1}:${m}`]);
}
const cambiar = (conexion: Conexion, quien: string, cita: string, estado: string) =>
  como(conexion, quien, "update public.appointments set status = $1 where id = $2", [estado, cita]);

/** Lo que esa conexión pida se revisa después: aquí solo se evita que cuente como un fallo suelto. */
const enCamino = (promesa: Promise<void>) => { promesa.catch(() => {}); return promesa; };

/** `una` hace todo lo suyo y se detiene justo antes de guardar; pasa lo de en medio, y entonces guarda. */
async function justoAntesDeGuardar(hacer: () => Promise<void>, enMedio: () => Promise<void>): Promise<void> {
  const { lista, soltar } = una.detener();
  const primera = enCamino(hacer());
  await Promise.race([lista, primera]);
  try {
    await enMedio();
  } finally {
    soltar();
  }
  await primera;
}

/** Las dos a la vez: la segunda se topa con la primera y la espera. Da cómo le fue a la segunda. */
async function cruzar(primero: () => Promise<void>, segundo: () => Promise<void>): Promise<{ segunda: Promise<void> }> {
  let segunda = Promise.resolve();
  await justoAntesDeGuardar(primero, async () => {
    segunda = enCamino(segundo());
    await otra.esperaAOtra(vigia);
  });
  return { segunda };
}

const limpiar = () => vigia.query("delete from public.appointments");
/** De quién es cada cita que quedó, a qué hora y cómo. */
const quedaron = async () => (await vigia.query<{ quien: string; hora: string; estado: string }>(
  `select buyer_id as quien, to_char(appointment_start, 'HH24:MI') as hora, status as estado
     from public.appointments order by product_id, appointment_start`)).rows.map(({ quien, hora, estado }) => [quien, hora, estado]);

/** El código y el texto con que la hoja de agendar dice «Ese horario acaba de ocuparse». */
const OCUPADO = { code: "23505", message: /ese horario ya esta ocupado/ };

test("dos personas confirman la misma hora: la segunda espera, y si la primera la guarda ya no la alcanza", async () => {
  await limpiar();
  const { segunda } = await cruzar(() => confirmar(una, ANA, "10:00"), () => confirmar(otra, BETO, "10:00"));
  await assert.rejects(segunda, OCUPADO);
  assert.deepEqual(await quedaron(), [[ANA, "10:00", "confirmed"]]);
  await confirmar(otra, BETO, "11:00");
  assert.deepEqual(await quedaron(), [[ANA, "10:00", "confirmed"], [BETO, "11:00", "confirmed"]], "la que sigue, sí");
});

test("si la primera no llega a guardarse, la hora es de quien esperaba", async () => {
  await limpiar();
  await una.exec("begin");
  await una.query(
    `insert into public.appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
     values ($1, $2, $3, $4, '10:00', '11:00')`, [CORTE, ANA, VENDE, DIA]);
  const segunda = enCamino(confirmar(otra, BETO, "10:00"));
  try {
    await otra.esperaAOtra(vigia);
  } finally {
    await una.exec("rollback");
  }
  await segunda;
  assert.deepEqual(await quedaron(), [[BETO, "10:00", "confirmed"]]);
});

test("dos horas distintas que se enciman tampoco caben a la vez; una después de la otra, sí", async () => {
  for (const [hora, cabe] of [["10:30", false], ["09:30", false], ["11:00", true]] as const) {
    await limpiar();
    const { segunda } = await cruzar(() => confirmar(una, ANA, "10:00"), () => confirmar(otra, BETO, hora));
    if (cabe) await segunda;
    else await assert.rejects(segunda, OCUPADO, hora);
    assert.deepEqual(await quedaron(), [[ANA, "10:00", "confirmed"], ...(cabe ? [[BETO, hora, "confirmed"]] : [])]);
  }
});

test("ocho personas confirman la misma hora de golpe: queda una sola cita", async () => {
  await limpiar();
  const conexiones = MUCHAS.map((_, n) => new Conexion(`persona-${n}`));
  try {
    const intentos = await Promise.allSettled(conexiones.map((conexion, n) => confirmar(conexion, MUCHAS[n]!, "12:00")));
    const guardadas = intentos.flatMap((intento, n) => (intento.status === "fulfilled" ? [MUCHAS[n]] : []));
    assert.equal(guardadas.length, 1);
    for (const intento of intentos) if (intento.status === "rejected") assert.equal((intento.reason as { code?: string }).code, OCUPADO.code);
    assert.deepEqual(await quedaron(), [[guardadas[0], "12:00", "confirmed"]]);
  } finally {
    conexiones.forEach((conexion) => conexion.cerrar());
  }
});

test("confirmar en otra publicación no espera a nadie", async () => {
  await limpiar();
  await justoAntesDeGuardar(() => confirmar(una, ANA, "10:00"), () => confirmar(otra, BETO, "10:00", { que: TINTE }));
  assert.deepEqual(await quedaron(), [[ANA, "10:00", "confirmed"], [BETO, "10:00", "confirmed"]]);
});

test("si las dos personas cambian la misma cita a la vez, queda lo que entró primero", async () => {
  for (const [primero, suyo, segundo, delOtro] of [[ANA, "cancelled", VENDE, "completed"], [VENDE, "completed", ANA, "cancelled"]] as const) {
    await limpiar();
    await confirmar(una, ANA, "10:00");
    const cita = (await vigia.query<{ id: string }>("select id from public.appointments")).rows[0]!.id;
    const { segunda } = await cruzar(() => cambiar(una, primero, cita, suyo), () => cambiar(otra, segundo, cita, delOtro));
    await assert.rejects(segunda, { message: new RegExp(`la cita ya esta ${suyo}`) });
    assert.deepEqual(await quedaron(), [[ANA, "10:00", suyo]]);
  }
});
