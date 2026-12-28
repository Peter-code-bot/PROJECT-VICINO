/** Los vencimientos con tope de tiempo y la lista por vencer (20261231003100), en PGlite: sin red ni llaves reales.
 *
 * vencer_ordenes guarda lo que alcanzó a hacer y deja lo demás para la vuelta siguiente, antes de que la base corte la
 * llamada a los 8 segundos; y el trabajador pregunta al final por los pagos de las órdenes que ya fallaron al vencer.
 * Tarda unos 30 segundos: los topes se miden con el reloj de verdad.
 *
 *   pnpm exec tsx scripts/test-pagos-vencimientos-con-tope-sql.ts */
import assert from "node:assert/strict";
import { crearProveedorFalso } from "../supabase/functions/_shared/pagos/proveedor-falso.ts";
import {
  A, B, D, actorDentro, cuentaPiloto, cuentaPruebas, db, hace, migracionesPagos, migration, montarBase, nombreReversa,
  nuevaVenta, ordenDentro, rejects, rejectsHint, reversa, rolDentro, scalar, servicioDentro, sinRastro, test,
} from "./pagos-sql/base";
import { pasadaDelTrabajador } from "./pagos-sql/t04-servicio";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231003100_pagos_vencimientos_con_tope.sql";
/** Lo que la base deja correr una llamada del servidor, en milisegundos. */
const CORTE = 8_000;

const vencer = async (): Promise<{ hechas: number; alertas: { alerta: string; orden_id: string }[]; tardo: number }> => {
  const inicio = performance.now();
  const r = await servicioDentro("SELECT vencer_ordenes()");
  return { hechas: r.expiradas + r.canceladas, alertas: r.alertas, tardo: performance.now() - inicio };
};
const enEstado = (ordenes: string[], estado: string): Promise<number> =>
  scalar("SELECT count(*)::int FROM ordenes_pago WHERE id = ANY($1) AND estado = $2", [ordenes, estado]);
/** Cada cambio de esa tabla se tarda ese tiempo, como con la base muy cargada. */
const seTarda = (tabla: string, cuando: string, ms: number): Promise<unknown> => db.exec(`
  CREATE FUNCTION public.lenta_de_prueba() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE v timestamptz := clock_timestamp();
    BEGIN WHILE clock_timestamp() < v + interval '${ms} ms' LOOP NULL; END LOOP; RETURN NEW; END $f$;
  CREATE TRIGGER lenta_de_prueba BEFORE ${cuando} ON public.${tabla} FOR EACH ROW EXECUTE FUNCTION public.lenta_de_prueba()`);
const yaNoSeTarda = (tabla: string): Promise<unknown> => db.exec(`ALTER TABLE public.${tabla} DISABLE TRIGGER lenta_de_prueba`);
const varias = async (cuantas: number, estado: string, campos: (i: number) => Record<string, unknown>): Promise<string[]> => {
  const ordenes: string[] = [];
  for (let i = 0; i < cuantas; i++) ordenes.push(await ordenDentro(await nuevaVenta(), estado, campos(i)));
  return ordenes;
};

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();

  await test("si vencer se tarda, guarda lo que alcanzó y la vuelta siguiente termina, de la más vieja a la más nueva", async () => {
    await sinRastro(async () => {
      await servicioDentro("SELECT vencer_ordenes()"); // nada de antes
      const ordenes = await varias(10, "pendiente_pago", (i) => ({ pagar_antes_de: hace(20 - i) }));
      await seTarda("sale_confirmations", "UPDATE", 1_000);
      const una = await vencer();
      assert.ok(una.tardo < CORTE - 500, `tardó ${una.tardo} ms`);
      assert.ok(una.hechas > 0 && una.hechas < 10, `venció ${una.hechas}`);
      assert.equal(await enEstado(ordenes.slice(0, una.hechas), "expirada"), una.hechas);
      assert.equal(await enEstado(ordenes.slice(una.hechas), "pendiente_pago"), 10 - una.hechas);
      assert.deepEqual(una.alertas, [], "las que esperan turno no fallaron");
      await yaNoSeTarda("sale_confirmations");
      assert.equal((await vencer()).hechas, 10 - una.hechas);
      assert.equal(await enEstado(ordenes, "expirada"), 10);
    });
  });

  await test("si avisar se tarda, abre unas alertas y las demás en la vuelta siguiente, sin repetir ninguna", async () => {
    await sinRastro(async () => {
      await servicioDentro("SELECT vencer_ordenes()");
      const atascadas = await varias(12, "captura_pendiente", () => ({ actualizada_at: hace(2) }));
      await seTarda("pagos_alertas", "INSERT", 1_000);
      const una = await vencer();
      assert.ok(una.tardo < CORTE - 500, `tardó ${una.tardo} ms`);
      assert.ok(una.alertas.length > 0 && una.alertas.length < 12, `abrió ${una.alertas.length}`);
      await yaNoSeTarda("pagos_alertas");
      const avisadas = [...una.alertas, ...(await vencer()).alertas].map(({ orden_id }) => orden_id);
      assert.deepEqual(avisadas.sort(), [...atascadas].sort());
      assert.deepEqual((await vencer()).alertas, []);
    });
  });

  await test("la que no pudo vencer se anota antes que las demás alertas: así deja de ir al frente", async () => {
    await sinRastro(async () => {
      await servicioDentro("SELECT vencer_ordenes()");
      await varias(12, "captura_pendiente", () => ({ actualizada_at: hace(2) }));
      await db.exec(`CREATE FUNCTION public.falla_de_prueba() RETURNS trigger LANGUAGE plpgsql AS $f$
          BEGIN RAISE EXCEPTION 'falla de prueba'; END $f$;
        CREATE TRIGGER falla_de_prueba BEFORE UPDATE ON public.sale_confirmations FOR EACH ROW
          WHEN (NEW.status = 'expired') EXECUTE FUNCTION public.falla_de_prueba()`);
      const [rota] = await varias(1, "pendiente_pago", () => ({ pagar_antes_de: hace(3) }));
      await seTarda("pagos_alertas", "INSERT", 1_000);
      assert.deepEqual((await vencer()).alertas[0], { alerta: "inconsistencia", orden_id: rota });
    });
  });

  await test("por vencer: pregunta primero por la de plazo más viejo, y al final por las que ya fallaron", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const orden = async (horas: number, pi: string): Promise<string> => {
        proveedor.fijarPago(pi, { estado: "requiere_pago" });
        return ordenDentro(await nuevaVenta(), "pendiente_pago", { pagar_antes_de: hace(horas), pago_externo_id: pi });
      };
      const fallaron = [await orden(90, "pi_fallo_a"), await orden(80, "pi_fallo_b")];
      await orden(3, "pi_vieja");
      await orden(2, "pi_media");
      const nueva = await orden(1, "pi_nueva");
      // Atendida o no, ya falló. Una alerta de otra cosa no la manda al final.
      await db.query("INSERT INTO pagos_alertas (tipo, orden_id, atendida_at) VALUES ('inconsistencia', $1, now()), ('inconsistencia', $2, NULL), ('autorizacion_por_vencer', $3, NULL)",
        [...fallaron, nueva]);
      const lista = async (n: number): Promise<string[]> => ((await servicioDentro("SELECT pagos_por_vencer($1)", [n])) as
        { pago_externo_id: string }[]).map(({ pago_externo_id }) => pago_externo_id);
      // El trabajador la recorre al revés, así que aquí van al frente.
      const toda = await lista(100);
      assert.deepEqual(toda.slice(2), ["pi_nueva", "pi_media", "pi_vieja"]);
      assert.deepEqual(toda.slice(0, 2).sort(), ["pi_fallo_a", "pi_fallo_b"]);
      // Si no caben todas, sobran las que ya fallaron y las de plazo más nuevo.
      assert.deepEqual([await lista(3), await lista(2)], [["pi_nueva", "pi_media", "pi_vieja"], ["pi_media", "pi_vieja"]]);
      // Las que ya fallaron se turnan entre ellas.
      const primeras = new Set<string>();
      for (let i = 0; i < 60 && primeras.size < 2; i++) primeras.add((await lista(100))[0]!);
      assert.equal(primeras.size, 2);

      await pasadaDelTrabajador(proveedor);
      const preguntadas = proveedor.llamadas.filter(({ metodo }) => metodo === "consultarPago")
        .map(({ pagoId }) => pagoId);
      assert.deepEqual(preguntadas.slice(0, 3), ["pi_vieja", "pi_media", "pi_nueva"]);
    });
  });

  await test("solo el servidor vence y lista", async () => {
    await sinRastro(async () => {
      for (const llamada of ["SELECT vencer_ordenes()", "SELECT pagos_por_vencer(5)"]) {
        for (const quien of [A, B, D]) await rejects(() => actorDentro(quien, llamada), "42501");
        await rejects(() => rolDentro("anon", { "request.jwt.claim.role": "anon" }, llamada), "42501");
        await rejectsHint(() => rolDentro("service_role", {}, llamada), "42501", "canal_de_servidor");
      }
    });
  });

  await test("se puede repetir, no se aplica sobre otro cuerpo y su reversa deja lo de antes", async () => {
    const texto = await migration(MIGRACION);
    const FUNCIONES = [["vencer_ordenes()", "d6268390368bb6e35275f15182058a77", "v"],
      ["pagos_por_vencer(integer)", "77e3bb1cfcf5e1e3cff43d8a9a3e42ab", "s"]] as const;
    const como = async (): Promise<unknown[]> => (await db.query(`SELECT md5(replace(p.prosrc, chr(13), '')) AS cuerpo,
        p.provolatile::text AS volatil, p.proconfig AS config FROM unnest($1::text[]) WITH ORDINALITY f(firma, n)
        JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.firma) ORDER BY f.n`, [FUNCIONES.map(([firma]) => firma)])).rows;
    await sinRastro(async () => {
      const puestas = await como();
      await db.exec(texto);
      assert.deepEqual(await como(), puestas);
      await db.exec(await reversa(nombreReversa(MIGRACION)));
      assert.deepEqual(await como(), FUNCIONES.map(([firma, cuerpo, volatil]) => ({ cuerpo, volatil,
        config: firma === "vencer_ordenes()" ? ['search_path=""', "lock_timeout=500ms"] : ['search_path=""'] })));
      await db.exec(texto);
      assert.deepEqual(await como(), puestas);
    });
    await sinRastro(async () => {
      await db.exec(`CREATE OR REPLACE FUNCTION public.vencer_ordenes() RETURNS jsonb LANGUAGE sql SET search_path = ''
        AS $$ SELECT '{}'::jsonb $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.vencer_ordenes\(\) no es el revisado/);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
