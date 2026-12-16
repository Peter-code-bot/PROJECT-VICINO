/** Pago al recibir (openspec/changes/2026-12-06-pago-al-recibir): contrato SQL en PGlite.
 * Monta la base (scripts/pagos-sql/base.ts: fixture copiada de scripts/test-venta-chat-sql.ts mas los
 * stubs de Supabase que pagos necesita, y los helpers), aplica las migraciones de pagos en orden,
 * corre las pruebas de cada tarea y al final "reversas". Sin base remota, credenciales ni .env.
 *
 * Donde pone cada tarea del carril DB (T-02..T-07) lo suyo:
 * - sus pruebas, en scripts/pagos-sql/t0N-<tema>.ts: una funcion async que exporta, junto con el
 *   nombre de su migracion, y que se registra abajo, en orden y antes de "reversas";
 * - su migracion, al final de MIGRACIONES;
 * - su reversa, AL FINAL de REVERSAS (la prueba las aplica de la mas nueva a la mas vieja), y en
 *   "reversas" la comprobacion de sus objetos sin el prefijo pagos_ (RPC, disparadores);
 * - los helpers que compartan, en base.ts.
 * Cada prueba deja inertes sus ordenes con `retirar` y prepara lo demas dentro de `sinRastro`.
 * Las ventas de `nuevaVenta` se quedan (pendientes y sin chat). Los topes y las ordenes vivas se
 * cuentan por comprador y vendedor (A, B): una orden viva que deje otra prueba los mueve.
 * Comando: pnpm exec tsx scripts/test-pago-al-recibir-sql.ts */
import assert from "node:assert/strict";
import {
  TABLAS_PAGOS, cuentaPiloto, cuentaPruebas, db, migration, montarBase, reversa, scalar, sinRastro, test,
} from "./pagos-sql/base";
import { BASE, pruebasBase } from "./pagos-sql/t01-base";
import { ESTADOS_MIGRACION, pruebasEstados } from "./pagos-sql/t02-estados";
import { CLIENTE_MIGRACION, FUNCIONES_T03, pruebasCliente } from "./pagos-sql/t03-cliente";
import { FUNCIONES_T04, SERVICIO_MIGRACION, pruebasServicio } from "./pagos-sql/t04-servicio";
import { ADMIN_MIGRACION, FUNCIONES_T05, pruebasAdmin } from "./pagos-sql/t05-admin";
import {
  DISPARADORES_T06, SIN_PAGOS_TRAS_REVERSA, VENTA_Y_CHAT_MIGRACION, prepararT06, pruebasVentaYChat,
} from "./pagos-sql/t06-venta-y-chat";
import { CRON_MIGRACION, prepararT07, pruebasCron } from "./pagos-sql/t07-cron";

// Migraciones de pagos, en orden. T-02..T-07 agregan la suya al final.
const MIGRACIONES: readonly string[] = [
  BASE,
  ESTADOS_MIGRACION,
  CLIENTE_MIGRACION,
  SERVICIO_MIGRACION,
  ADMIN_MIGRACION,
  VENTA_Y_CHAT_MIGRACION,
  CRON_MIGRACION,
];

// Reversas en orden de migracion: cada tarea agrega la suya AL FINAL.
const REVERSAS: readonly string[] = [
  "20261216140000_pagos_base_rollback.sql",
  "20261216140100_pagos_estados_rollback.sql",
  "20261216140200_pagos_rpc_cliente_rollback.sql",
  "20261216140300_pagos_rpc_servicio_rollback.sql",
  "20261216140400_pagos_rpc_admin_rollback.sql",
  "20261216140500_pagos_cambios_venta_y_chat_rollback.sql",
  "20261216140600_pagos_cron_rollback.sql",
];

// Lo que las migraciones de pagos crean sin el prefijo pagos_: tras las reversas no queda.
const FUNCIONES_SIN_PREFIJO: readonly string[] = [...FUNCIONES_T03, ...FUNCIONES_T04, ...FUNCIONES_T05];
const DISPARADORES: readonly (readonly [string, string])[] = [
  ["sale_confirmations", "pagos_guardia_venta_protegida"],
  ...DISPARADORES_T06,
];

// Preparacion del fixture que alguna tarea necesita antes de aplicar las migraciones.
const PREPARAR: readonly (() => Promise<void>)[] = [prepararT06, prepararT07];

async function main(): Promise<void> {
  await montarBase();
  for (const preparar of PREPARAR) await preparar();
  for (const nombre of MIGRACIONES) await db.exec(await migration(nombre));

  await cuentaPiloto();

  // Pruebas de cada tarea, en orden. T-02..T-07 registran su modulo aqui, antes de "reversas".
  await pruebasBase();
  await pruebasEstados();
  await pruebasCliente();
  await pruebasServicio();
  await pruebasAdmin();
  await pruebasVentaYChat();
  await pruebasCron();

  await test("reversas: dejan la base como antes", async () => {
    const textos = await Promise.all(REVERSAS.map(reversa));
    // La prueba las corre dentro de su transaccion: un BEGIN o COMMIT propio la romperia.
    textos.forEach((texto, i) => assert.doesNotMatch(texto,
      /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b\s*;/im, `${REVERSAS[i]} trae control de transaccion`));
    const ventas = await scalar("SELECT count(*)::int FROM sale_confirmations");
    await sinRastro(async () => {
      for (const texto of [...textos].reverse()) await db.exec(texto);
      for (const tabla of TABLAS_PAGOS)
        assert.equal(await scalar("SELECT to_regclass($1) IS NULL", [`public.${tabla}`]), true, `${tabla} sigue`);
      assert.equal(await scalar(`SELECT count(*)::int FROM pg_proc
        WHERE pronamespace='public'::regnamespace AND proname LIKE 'pagos\\_%'`), 0);
      for (const f of FUNCIONES_SIN_PREFIJO)
        assert.equal(await scalar(`SELECT count(*)::int FROM pg_proc
          WHERE pronamespace='public'::regnamespace AND proname=$1`, [f]), 0, `${f} sigue`);
      for (const [tabla, disparador] of DISPARADORES)
        assert.equal(await scalar(`SELECT count(*)::int FROM pg_trigger
          WHERE tgrelid=$1::regclass AND tgname=$2`, [`public.${tabla}`, disparador]), 0, `${disparador} sigue`);
      for (const [funcion, mencion] of SIN_PAGOS_TRAS_REVERSA) {
        const definiciones = (await db.query(`SELECT pg_get_functiondef(p.oid) AS d FROM pg_proc p
          WHERE p.pronamespace='public'::regnamespace AND p.proname=$1`, [funcion])).rows as { d: string }[];
        assert.equal(definiciones.length, 1, `${funcion} debe quedar, con una sola firma`);
        assert.ok(!definiciones[0].d.includes(mencion), `${funcion} sigue con ${mencion}`);
      }
      assert.equal(await scalar(`SELECT count(*)::int FROM information_schema.columns
        WHERE table_schema='public' AND table_name='sale_confirmations' AND column_name='modo_cobro'`), 0);
      assert.equal(await scalar("SELECT to_regclass('public.messages_unique_pago_aviso') IS NULL"), true);
      assert.equal(await scalar("SELECT count(*)::int FROM cron.job WHERE jobname LIKE 'pagos-%'"), 0);
      assert.equal(await scalar("SELECT count(*)::int FROM sale_confirmations"), ventas);
      // La llave se queda a proposito: borrarla invalida los codigos vivos.
      assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name='pagos_codigo_llave'"), 1);
    });
    assert.equal(await scalar("SELECT to_regclass('public.ordenes_pago') IS NOT NULL"), true);
  });

  console.log(`\n${cuentaPruebas()} pruebas de pagos`);
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
