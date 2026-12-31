/** Pago al recibir (openspec/changes/2026-12-06-pago-al-recibir): contrato SQL en PGlite.
 * Monta la base (scripts/pagos-sql/base.ts: fixture copiada de scripts/test-venta-chat-sql.ts mas los
 * stubs de Supabase que pagos necesita, y los helpers), aplica las migraciones de pagos en orden,
 * corre las pruebas de cada tarea y al final "reversas". Sin base remota, credenciales ni .env.
 *
 * Que trae un cambio de pagos:
 * - su migracion, supabase/migrations/<version>_pagos_<tema>.sql, y su reversa,
 *   docs/rollback/<migracion>_rollback.sql: se descubren por el nombre, no hay lista que tocar
 *   (la prueba aplica las reversas de la mas nueva a la mas vieja);
 * - sus pruebas, junto a las del mismo tema en scripts/pagos-sql/t0N-<tema>.ts;
 * - en "reversas", la comprobacion de sus objetos sin el prefijo pagos_ (RPC, disparadores);
 * - los helpers que compartan, en base.ts.
 * Cada prueba deja inertes sus ordenes con `retirar` y prepara lo demas dentro de `sinRastro`.
 * Las ventas de `nuevaVenta` se quedan (pendientes y sin chat). Los topes y las ordenes vivas se
 * cuentan por comprador y vendedor (A, B): una orden viva que deje otra prueba los mueve.
 * Comando: pnpm exec tsx scripts/test-pago-al-recibir-sql.ts */
import assert from "node:assert/strict";
import {
  TABLAS_PAGOS, bloque, cuentaPiloto, cuentaPruebas, db, migracionesPagos, migration, montarBase, nombreReversa,
  reversa, scalar, sinRastro, test,
} from "./pagos-sql/base";
import { BASE, pruebasBase } from "./pagos-sql/t01-base";
import { ESTADOS_MIGRACION, pruebasEstados } from "./pagos-sql/t02-estados";
import { CLIENTE_MIGRACION, FUNCIONES_T03, RESPUESTA_MIGRACION, pruebasCliente } from "./pagos-sql/t03-cliente";
import { FUNCIONES_T04, SERVICIO_MIGRACION, pruebasServicio } from "./pagos-sql/t04-servicio";
import { ADMIN_MIGRACION, FUNCIONES_T05, pruebasAdmin } from "./pagos-sql/t05-admin";
import {
  DISPARADORES_T06, SIN_PAGOS_TRAS_REVERSA, VENTA_Y_CHAT_MIGRACION, prepararT06, pruebasVentaYChat,
} from "./pagos-sql/t06-venta-y-chat";
import { CRON_MIGRACION, prepararT07, pruebasCron } from "./pagos-sql/t07-cron";

// Las siete con las que nacio pagos, en orden: lo que se descubre por el nombre empieza por ellas.
const PRIMERAS: readonly string[] = [
  BASE,
  ESTADOS_MIGRACION,
  CLIENTE_MIGRACION,
  SERVICIO_MIGRACION,
  ADMIN_MIGRACION,
  VENTA_Y_CHAT_MIGRACION,
  CRON_MIGRACION,
];

// Las que se pueden repetir: su freno acepta tambien los cuerpos que ellas dejan. Las siete ultimas tienen su propia
// prueba (scripts/test-pagos-<tema>-sql.ts).
const SE_REPITEN: readonly string[] = [
  RESPUESTA_MIGRACION,
  "20261231000300_pagos_avisos_a_las_dos_partes.sql",
  "20261231000400_pagos_pausa_general.sql",
  "20261231000500_pagos_fotos_y_alertas.sql",
  "20261231000900_pagos_comparacion_diaria.sql",
  "20261231003000_pagos_devoluciones.sql",
  "20261231003100_pagos_vencimientos_con_tope.sql",
  "20261231007500_pagos_cuenta_sin_acceso.sql",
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
  const migraciones = await migracionesPagos();
  assert.deepEqual(migraciones.slice(0, PRIMERAS.length), PRIMERAS);
  for (const nombre of migraciones) await db.exec(await migration(nombre));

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
    const reversas = migraciones.map(nombreReversa);
    const textos = await Promise.all(reversas.map(reversa));
    // La prueba las corre dentro de su transaccion: un BEGIN o COMMIT propio la romperia.
    textos.forEach((texto, i) => assert.doesNotMatch(texto,
      /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b\s*;/im, `${reversas[i]} trae control de transaccion`));
    const ventas = await scalar("SELECT count(*)::int FROM sale_confirmations");
    await sinRastro(async () => {
      for (let i = textos.length - 1; i >= 0; i--) {
        // El freno de una migracion exige los cuerpos que reemplaza: con ella puesta se niega, y tras su reversa pasa.
        const texto = await migration(migraciones[i]);
        const freno = texto.includes("DO $freno$") ? bloque(texto, "freno") : null;
        if (SE_REPITEN.includes(migraciones[i])) {
          await db.exec(texto);
        } else if (freno) {
          await db.exec("SAVEPOINT freno");
          await assert.rejects(() => db.exec(freno), /el cuerpo vivo de .+ no es el revisado/, migraciones[i]);
          await db.exec("ROLLBACK TO SAVEPOINT freno");
        }
        await db.exec(textos[i]);
        if (freno) await db.exec(freno);
      }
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
