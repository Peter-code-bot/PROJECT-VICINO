/** T-07 (cron del trabajador y latido): dos jobs de pg_cron, la llamada al trabajador con la URL
 * y el secreto de Vault, y la revision del latido. pg_cron y pg_net son stubs: cron.job guarda los
 * jobs y net.http_post guarda cada llamada en net.llamadas, sin red. */
import assert from "node:assert/strict";
import { B, cuentaPiloto, db, hace, scalar, sinRastro, test } from "./base";

export const CRON_MIGRACION = "20261217090600_pagos_cron.sql";

/** Antes de las migraciones de pagos: los esquemas de prueba cron y net, con las firmas de
 * pg_cron y pg_net que usan las migraciones del repo. */
export async function prepararT07(): Promise<void> {
  await db.exec(`
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text NOT NULL,
      command text NOT NULL);
    CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job (jobname, schedule, command) VALUES (job_name, schedule, command)
      ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command
      RETURNING jobid $$;
    CREATE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM cron.job WHERE jobname = job_name;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'could not find valid entry for job ''%''', job_name;
      END IF;
      RETURN true;
    END $$;
    CREATE SCHEMA net;
    CREATE TABLE net.llamadas (id bigserial PRIMARY KEY, url text, body jsonb, headers jsonb,
      timeout_milliseconds integer);
    CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
      headers jsonb DEFAULT '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds integer DEFAULT 5000)
      RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO net.llamadas (url, body, headers, timeout_milliseconds)
      VALUES (url, body, headers, timeout_milliseconds) RETURNING id $$;
  `);
}

const URL_PRUEBA = "https://trabajador.invalid/functions/v1/pagos-trabajador";
const SECRETO_PRUEBA = "secreto-de-prueba-no-real";
const secreto = (nombre: string, valor: string): Promise<unknown> =>
  db.query("SELECT vault.create_secret($1, $2)", [valor, nombre]);
const llamadas = (): Promise<any[]> =>
  db.query("SELECT url, body, headers, timeout_milliseconds FROM net.llamadas ORDER BY id").then((r) => r.rows);
const alertasLatido = (): Promise<number> =>
  scalar("SELECT count(*)::int FROM pagos_alertas WHERE tipo='trabajador_sin_latido' AND atendida_at IS NULL");

export async function pruebasCron(): Promise<void> {
  await test("cron: jobs con nombre y frecuencia", async () => {
    assert.deepEqual((await db.query("SELECT jobname, schedule, command FROM cron.job WHERE jobname LIKE 'pagos-%' ORDER BY jobname")).rows.map(
      (j: any) => [j.jobname, j.schedule, j.command.replace(/\s+/g, " ").trim()]), [
      ["pagos-revisar-latido-5m", "*/5 * * * *", "SELECT public.pagos_revisar_latido()"],
      ["pagos-trabajador-1m", "* * * * *", "SELECT public.pagos_llamar_trabajador()"],
    ]);
    for (const f of ["pagos_llamar_trabajador()", "pagos_revisar_latido()"])
      for (const rol of ["anon", "authenticated", "service_role"])
        assert.equal(await scalar("SELECT has_function_privilege($1, $2, 'EXECUTE')", [rol, `public.${f}`]), false, f);
    // La migracion no lleva URL ni secretos escritos.
    for (const job of (await db.query("SELECT command FROM cron.job WHERE jobname LIKE 'pagos-%'")).rows as any[])
      assert.doesNotMatch(job.command, /https?:|Bearer/);
  });

  await test("cron: sin secretos no llama; con secretos llama con la URL de Vault", async () => {
    await sinRastro(async () => {
      assert.equal(await scalar("SELECT pagos_llamar_trabajador()"), null);
      await secreto("pagos_trabajador_url", URL_PRUEBA);
      assert.equal(await scalar("SELECT pagos_llamar_trabajador()"), null, "falta el secreto");
      assert.equal((await llamadas()).length, 0);
      await secreto("pagos_trabajador_secret", SECRETO_PRUEBA);
      const id = await scalar("SELECT pagos_llamar_trabajador()");
      assert.notEqual(id, null);
      assert.deepEqual(await llamadas(), [{
        url: URL_PRUEBA, body: {}, timeout_milliseconds: 30000,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRETO_PRUEBA}` },
      }]);
      // Un valor vacio cuenta como faltante.
      await db.query("UPDATE vault.secrets SET secret = '' WHERE name = 'pagos_trabajador_url'");
      assert.equal(await scalar("SELECT pagos_llamar_trabajador()"), null);
      assert.equal((await llamadas()).length, 1);
    });
  });

  await test("latido: alerta solo con vendedores del piloto", async () => {
    await sinRastro(async () => {
      await db.query("UPDATE pagos_alertas SET atendida_at = now() WHERE tipo='trabajador_sin_latido'");
      await db.query("UPDATE pagos_cuentas_vendedor SET habilitado_piloto = false");
      await db.query("UPDATE pagos_latido SET ultimo_at = $1", [hace(1)]);
      await db.query("SELECT pagos_revisar_latido()");
      assert.equal(await alertasLatido(), 0);
      await cuentaPiloto({ user: B });
      await db.query("UPDATE pagos_latido SET ultimo_at = now() - interval '2 minutes'");
      await db.query("SELECT pagos_revisar_latido()");
      assert.equal(await alertasLatido(), 0, "latido reciente");
      await db.query("UPDATE pagos_latido SET ultimo_at = now() - interval '10 minutes'");
      await db.query("SELECT pagos_revisar_latido()");
      assert.equal(await alertasLatido(), 1);
      await db.query("SELECT pagos_revisar_latido()");
      assert.equal(await alertasLatido(), 1, "no la duplica");
      assert.equal(await scalar("SELECT cuenta_id IS NULL AND orden_id IS NULL FROM pagos_alertas WHERE tipo='trabajador_sin_latido' AND atendida_at IS NULL"), true);
      // Sin fila de latido tambien alerta.
      await db.query("UPDATE pagos_alertas SET atendida_at = now() WHERE tipo='trabajador_sin_latido'");
      await db.query("DELETE FROM pagos_latido");
      await db.query("SELECT pagos_revisar_latido()");
      assert.equal(await alertasLatido(), 1);
    });
  });
}
