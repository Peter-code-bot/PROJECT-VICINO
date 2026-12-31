/** La cuenta de un vendedor que ya no da acceso (20261231007500), en PGlite: sin red, cuentas ni llaves reales.
 *
 * Sus compras dejan de contar como «faltan por comparar» y sale una sola alerta de esa cuenta, que no se repite; si la
 * cuenta vuelve, se comparan. Una llave mala, o cualquier otro error, sigue saliendo como siempre. Corre sobre las
 * migraciones reales de los pagos (scripts/pagos-sql/base.ts), con el trabajador de verdad y el procesador simulado.
 *
 *   pnpm exec tsx scripts/test-pagos-cuenta-sin-acceso-sql.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { textoDeAlerta } from "../apps/web/lib/pagos/alertas";
import { crearProveedorFalso, type ProveedorFalso } from "../supabase/functions/_shared/pagos/proveedor-falso.ts";
import {
  A, B, D, actorDentro, cuentaPiloto, cuentaPruebas, db, hace, migracionesPagos, migration, montarBase, nombreReversa,
  nuevaVenta, ordenDentro, rejects, rejectsHint, reversa, rolDentro, scalar, servicioDentro, sinRastro, test,
} from "./pagos-sql/base";
import { pasadaDelTrabajador } from "./pagos-sql/t04-servicio";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231007500_pagos_cuenta_sin_acceso.sql";
const DIAS = 24;
const MONTO = 15_000;
/** La tienda que cierra su cuenta, y otras dos que siguen igual. */
const [CERRADA, OTRA, TERCERA] = ["acct_falso_B", "acct_falso_otra", "acct_falso_tercera"];

type Fila = Record<string, unknown>;
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];

/** Pasan las horas. `now()` no avanza dentro de una prueba: se recorren hacia atrás todas las fechas de los pagos. */
async function pasan(horas: number): Promise<void> {
  for (const { tabla, cambios } of await filas(`SELECT table_name AS tabla, string_agg(quote_ident(column_name) || ' = '
      || quote_ident(column_name) || ' - $1::interval', ', ') AS cambios
    FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp with time zone'
     AND table_name IN ('ordenes_pago', 'pagos_alertas') GROUP BY 1`))
    await db.query(`UPDATE ${tabla} SET ${cambios}`, [`${horas} hours`]);
}

/** Una compra cobrada en esa cuenta hace tantas horas, igual en VICINO y en el procesador. */
async function cobrada(proveedor: ProveedorFalso, cuenta: string, horas = 25): Promise<string> {
  const pago = `pi_falso_${randomUUID()}`;
  proveedor.fijarPago(pago, { estado: "capturado", capturado: MONTO });
  return ordenDentro(await nuevaVenta(), "cobrada", { cuenta_externa_id: cuenta, pago_externo_id: pago,
    cobrada_at: hace(horas), cerrada_at: hace(horas), actualizada_at: hace(horas) });
}
/** Lo que corre solo: el trabajador y, después, la revisión de la base. Cada 7 horas, que ya deja intentar otra vez. */
async function corre(proveedor: ProveedorFalso, horas: number): Promise<void> {
  for (let van = 0; van < horas; van += 7) {
    await pasadaDelTrabajador(proveedor);
    await db.query("SELECT pagos_revisar_latido()");
    await pasan(7);
  }
}
const revisar = (): Promise<unknown> => db.query("SELECT pagos_revisar_latido()");
const alertas = (): Promise<Fila[]> => filas(`SELECT a.cuenta_id, a.orden_id, a.detalle, a.atendida_at IS NOT NULL AS atendida
  FROM pagos_alertas a WHERE a.tipo = 'inconsistencia' ORDER BY a.creada_at`);
const cuentaDe = (vendedor: string): Promise<string> => scalar("SELECT id FROM pagos_cuentas_vendedor WHERE user_id = $1", [vendedor]);
const deLaCuenta = async (ordenes: string, atendida = false): Promise<Fila> =>
  ({ cuenta_id: await cuentaDe(B), orden_id: null, detalle: { motivo: "cuenta_sin_acceso", ordenes }, atendida });
const sinComparar = (ordenes: string, atendida = false): Fila =>
  ({ cuenta_id: null, orden_id: null, detalle: { motivo: "sin_comparar", ordenes }, atendida });
async function atender(): Promise<void> {
  for (const { id } of await filas("SELECT id FROM pagos_alertas WHERE atendida_at IS NULL"))
    await servicioDentro("SELECT pagos_atender_alerta($1, $2, 'revisada en la prueba')", [D, id]);
}
const pagoDe = (orden: string): Promise<string> => scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id = $1", [orden]);
const seComparo = (orden: string): Promise<boolean> =>
  scalar("SELECT comparada_at IS NOT NULL FROM ordenes_pago WHERE id = $1", [orden]);
/** Una tienda sin acceso, con dos compras, y otra que sigue bien. */
async function unaCerrada(): Promise<{ proveedor: ProveedorFalso; suyas: string[] }> {
  const proveedor = crearProveedorFalso();
  const suyas = [await cobrada(proveedor, CERRADA), await cobrada(proveedor, CERRADA)];
  await cobrada(proveedor, OTRA);
  proveedor.fijarAcceso(CERRADA, false);
  return { proveedor, suyas };
}

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();

  await test("una tienda cierra su cuenta: sale una sola alerta suya, y no vuelve a salir aunque la atiendan", async () => {
    await sinRastro(async () => {
      const { proveedor, suyas } = await unaCerrada();
      await corre(proveedor, 5 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2")]);
      const { titulo, paso } = textoDeAlerta("inconsistencia", { motivo: "cuenta_sin_acceso", ordenes: "2" });
      assert.deepEqual(await filas("SELECT user_id, titulo, mensaje FROM notifications WHERE tipo = 'alerta_de_pago'"),
        [{ user_id: D, titulo, mensaje: paso }], "sonó una vez, y lo que suena es lo que explica la página");
      await atender();
      await corre(proveedor, 5 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true)]);
      assert.deepEqual(await Promise.all(suyas.map(seComparo)), [false, false], "no se dan por buenas");
    });
  });

  await test("si la cuenta vuelve a dar acceso, sus compras se comparan y lo que se perdió se nota", async () => {
    await sinRastro(async () => {
      const { proveedor, suyas } = await unaCerrada();
      await corre(proveedor, 5 * DIAS);
      proveedor.fijarAcceso(CERRADA, true);
      proveedor.fijarPago(await pagoDe(suyas[0]!), { reembolsado: 4_000 });
      await corre(proveedor, 14);
      assert.deepEqual(await Promise.all(suyas.map(seComparo)), [true, true]);
      assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id = $1", [suyas[0]]), "en_disputa", "la devolución que nadie avisó");
      assert.deepEqual(await alertas(), [await deLaCuenta("0")], "la que sigue abierta lo dice, y no sale la de siempre");
      await atender();
      await corre(proveedor, 3 * DIAS);
      assert.equal((await alertas()).length, 1);
      // Si la vuelve a cerrar, eso sí es nuevo.
      proveedor.fijarAcceso(CERRADA, false);
      await corre(proveedor, 5 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("0", true), await deLaCuenta("2")]);
    });
  });

  await test("si después de atenderla hay más compras sin acceso, sale otra; con las mismas, no", async () => {
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      // Las de hace un rato todavía no se intentan: la primera alerta no las cuenta.
      for (let van = 0; van < 3; van += 1) await cobrada(proveedor, CERRADA, 2);
      await corre(proveedor, 7);
      await atender();
      await corre(proveedor, 5 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true), await deLaCuenta("5")]);
      await atender();
      await corre(proveedor, 5 * DIAS);
      assert.equal((await alertas()).length, 2);
    });
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      await corre(proveedor, 2 * DIAS);
      await atender();
      // Vincula otra cuenta, vende, y la cierra antes de que esa venta se compare.
      await db.query("UPDATE pagos_cuentas_vendedor SET cuenta_externa_id = 'acct_falso_nueva' WHERE user_id = $1", [B]);
      await cobrada(proveedor, "acct_falso_nueva");
      proveedor.fijarAcceso("acct_falso_nueva", false);
      await corre(proveedor, 5 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true), await deLaCuenta("3")]);
    });
  });

  await test("si volvió y la cerró otra vez con la alerta abierta, al atenderla no sale otra igual", async () => {
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      await corre(proveedor, DIAS);
      proveedor.fijarAcceso(CERRADA, true);
      await corre(proveedor, 2 * DIAS);
      proveedor.fijarAcceso(CERRADA, false);
      await corre(proveedor, 2 * DIAS);
      await atender();
      await corre(proveedor, 2 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true)]);
    });
  });

  await test("si volvió después de atenderla y la cerró otra vez, sale otra aunque sean las mismas compras", async () => {
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      await corre(proveedor, DIAS);
      await atender();
      proveedor.fijarAcceso(CERRADA, true);
      await corre(proveedor, 2 * DIAS);
      proveedor.fijarAcceso(CERRADA, false);
      await corre(proveedor, 2 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true), await deLaCuenta("2")]);
    });
  });

  await test("si la cuenta vuelve y un pago viejo sigue sin leerse por otra cosa, cuenta unos días y ya", async () => {
    await sinRastro(async () => {
      const { proveedor, suyas } = await unaCerrada();
      const [mala, buena] = suyas as [string, string];
      const enLista = (): Promise<number> => scalar("SELECT count(*)::int FROM pagos_por_comparar() WHERE orden_id = $1", [mala]);
      await corre(proveedor, 2 * DIAS);
      await atender();
      await pasan(200 * DIAS);
      await cobrada(proveedor, OTRA);
      proveedor.fijarAcceso(CERRADA, true);
      await db.query("UPDATE ordenes_pago SET pago_externo_id = 'pi_falso_que_no_contesta' WHERE id = $1", [mala]);
      await corre(proveedor, 3 * DIAS);
      assert.equal(await seComparo(buena), true);
      assert.deepEqual((await alertas()).slice(1), [sinComparar("1")], "volvió la cuenta: otro error cuenta como siempre");
      await corre(proveedor, 5 * DIAS);
      assert.deepEqual([await enLista(), (await alertas()).slice(1)], [0, [sinComparar("0")]]);
      await atender();
      await corre(proveedor, 3 * DIAS);
      assert.equal((await alertas()).length, 2);
    });
  });

  await test("aunque pasen los 120 días las compras siguen pendientes, y al volver la cuenta se comparan", async () => {
    await sinRastro(async () => {
      const { proveedor, suyas } = await unaCerrada();
      await corre(proveedor, 3 * DIAS);
      await atender();
      await pasan(200 * DIAS);
      await revisar();
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true)]);
      await cobrada(proveedor, OTRA);
      proveedor.fijarAcceso(CERRADA, true);
      await corre(proveedor, 14);
      assert.deepEqual(await Promise.all(suyas.map(seComparo)), [true, true]);
      await pasan(2 * DIAS);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_por_comparar() WHERE orden_id = ANY($1)", [suyas]), 0, "ya no se comparan para siempre");
    });
  });

  await test("cuando una cuenta vuelve con muchas compras, no sale «faltan por comparar» antes de poder compararlas", async () => {
    await sinRastro(async () => {
      const { proveedor, suyas } = await unaCerrada();
      await corre(proveedor, 5 * DIAS);
      proveedor.fijarAcceso(CERRADA, true);
      // Se alcanzó a comparar solo una, y corre la revisión.
      const [una, falta] = suyas;
      await servicioDentro("SELECT pagos_anotar_comparacion($1, $2)", [una, JSON.stringify(await proveedor.consultarPago(
        { pagoId: await pagoDe(una!), cuentaId: CERRADA }))]);
      await revisar();
      assert.deepEqual(await alertas(), [await deLaCuenta("0")]);
      assert.deepEqual((await servicioDentro("SELECT pagos_tomar_comparaciones(20)") as Fila[]).map((o) => o.orden_id), [falta], "va enseguida");
      // Pero si de verdad se queda sin comparar, ya cuenta como cualquiera.
      await revisar();
      assert.deepEqual((await alertas()).at(-1), sinComparar("1"));
    });
  });

  await test("una llave que no sirve no parece que todas las tiendas cerraron: sale la alerta de siempre", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const cuentas = [CERRADA, OTRA, TERCERA];
      const ordenes = [];
      for (const cuenta of cuentas) ordenes.push(await cobrada(proveedor, cuenta));
      await corre(proveedor, 2 * DIAS); // hasta aquí todo bien
      assert.deepEqual(await alertas(), []);
      for (const cuenta of cuentas) proveedor.fijarAcceso(cuenta, false);
      await corre(proveedor, 4 * DIAS);
      assert.deepEqual(await alertas(), [sinComparar("3")]);
      await atender();
      await corre(proveedor, 2 * DIAS);
      assert.deepEqual((await alertas()).slice(1), [sinComparar("3")], "y al otro día sale otra, como siempre");
      // Se arregla la llave y una tienda contesta antes que las demás: no por eso las otras cerraron.
      for (const cuenta of cuentas) proveedor.fijarAcceso(cuenta, true);
      await servicioDentro("SELECT pagos_anotar_comparacion($1, $2)", [ordenes[0], JSON.stringify(await proveedor.consultarPago(
        { pagoId: await pagoDe(ordenes[0]!), cuentaId: CERRADA }))]);
      await revisar();
      assert.equal((await alertas()).filter((a) => (a.detalle as Fila).motivo === "cuenta_sin_acceso").length, 0);
      await corre(proveedor, 14);
      assert.deepEqual((await alertas()).map((a) => (a.detalle as Fila).motivo), ["sin_comparar", "sin_comparar"]);
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_pago WHERE sin_acceso_at IS NOT NULL OR sin_acceso_confirmado_at IS NOT NULL"), 0);
    });
  });

  await test("con una sola tienda no hay cómo saber si es la llave: sigue como siempre", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      await cobrada(proveedor, CERRADA);
      proveedor.fijarAcceso(CERRADA, false);
      await corre(proveedor, 3 * DIAS);
      assert.deepEqual(await alertas(), [sinComparar("1")]);
      // Otra tienda vende y su pago sí se lee: entonces sí se sabe, y la de siempre baja a cero.
      await cobrada(proveedor, OTRA);
      await corre(proveedor, 14);
      assert.deepEqual(await alertas(), [sinComparar("0"), await deLaCuenta("1")]);
    });
  });

  await test("que conteste la misma cuenta no confirma nada: hace falta otra", async () => {
    await sinRastro(async () => {
      const [una, otra] = [await cobrada(crearProveedorFalso(), CERRADA), await cobrada(crearProveedorFalso(), CERRADA)];
      const negada = (): Promise<unknown> => servicioDentro("SELECT pagos_anotar_sin_acceso($1)", [una]);
      const confirmada = (): Promise<boolean> => scalar("SELECT sin_acceso_confirmado_at IS NOT NULL FROM ordenes_pago WHERE id = $1", [una]);
      await negada();
      await pasan(1);
      await db.query("UPDATE ordenes_pago SET comparada_at = now() WHERE id = $1", [otra]);
      await negada();
      assert.equal(await confirmada(), false);
      await db.query("UPDATE ordenes_pago SET cuenta_externa_id = $2 WHERE id = $1", [otra, OTRA]);
      await negada();
      assert.equal(await confirmada(), false, "contestó, pero no después de la última negativa");
      await pasan(0.1);
      await db.query("UPDATE ordenes_pago SET comparada_at = now() WHERE id = $1", [otra]);
      await pasan(0.1);
      await negada();
      assert.equal(await confirmada(), true);
    });
  });

  await test("la llave falla dos veces y en medio esta compra dio otro error: no parece que la tienda cerró", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const [suya, otra] = [await cobrada(proveedor, CERRADA), await cobrada(proveedor, OTRA)];
      const llave = (sirve: boolean): void => { for (const cuenta of [CERRADA, OTRA]) proveedor.fijarAcceso(cuenta, sirve); };
      const suPago = await pagoDe(suya);
      llave(false);
      await corre(proveedor, 7);
      llave(true);
      await db.query("UPDATE ordenes_pago SET pago_externo_id = 'pi_falso_que_no_contesta' WHERE id = $1", [suya]);
      await corre(proveedor, 7);
      assert.equal(await seComparo(otra), true);
      await db.query("UPDATE ordenes_pago SET pago_externo_id = $2 WHERE id = $1", [suya, suPago]);
      llave(false);
      await corre(proveedor, 3 * DIAS);
      assert.deepEqual(await alertas(), [sinComparar("2")]);
    });
  });

  await test("si las tiendas se comparan a horas distintas, se confirma sin esperar seis horas", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const suya = await cobrada(proveedor, CERRADA, 25);
      proveedor.fijarAcceso(CERRADA, false);
      await pasadaDelTrabajador(proveedor);
      const otra = await cobrada(proveedor, OTRA, 24.5);
      await pasan(1);
      await pasadaDelTrabajador(proveedor);
      assert.equal(await seComparo(otra), true);
      await revisar();
      assert.deepEqual(await alertas(), [], "una sola negativa, y en otra pasada, no basta");
      await pasan(0.1);
      await pasadaDelTrabajador(proveedor);
      await revisar();
      assert.deepEqual(await alertas(), [await deLaCuenta("1")]);
      assert.equal(await seComparo(suya), false);
    });
  });

  await test("si la negaron una vez y luego falla por otro error, se intenta una vez más y no en cada pasada", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const suya = await cobrada(proveedor, CERRADA, 25);
      proveedor.fijarAcceso(CERRADA, false);
      await pasadaDelTrabajador(proveedor);
      proveedor.fijarAcceso(CERRADA, true);
      await db.query("UPDATE ordenes_pago SET pago_externo_id = 'pi_falso_que_no_contesta' WHERE id = $1", [suya]);
      const otra = await cobrada(proveedor, OTRA, 24.5);
      await pasan(1);
      await pasadaDelTrabajador(proveedor);
      assert.equal(await seComparo(otra), true);
      // Dos horas y media en las que nadie más contesta.
      for (let van = 0; van < 10; van += 1) {
        await pasan(0.25);
        await revisar();
        await pasadaDelTrabajador(proveedor);
      }
      assert.equal(proveedor.llamadas.filter((l) => l.pagoId === "pi_falso_que_no_contesta").length, 1);
    });
  });

  await test("cualquier otro error del procesador sigue contando como falta por comparar", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const [falla, buena] = [await cobrada(proveedor, CERRADA), await cobrada(proveedor, OTRA)];
      await db.query("UPDATE ordenes_pago SET pago_externo_id = 'pi_falso_que_no_contesta' WHERE id = $1", [falla]);
      await corre(proveedor, 3 * DIAS);
      assert.deepEqual([await alertas(), await seComparo(buena)], [[sinComparar("1")], true]);
      assert.equal(await scalar("SELECT sin_acceso_at IS NULL FROM ordenes_pago WHERE id = $1", [falla]), true);
    });
  });

  await test("dos tiendas cerradas son dos alertas, y cada una dice cuántas compras son", async () => {
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      await db.query("INSERT INTO pagos_cuentas_vendedor (user_id, proveedor, cuenta_externa_id) VALUES ($1, 'falso', $2)", [A, TERCERA]);
      await cobrada(proveedor, TERCERA);
      proveedor.fijarAcceso(TERCERA, false);
      await corre(proveedor, 3 * DIAS);
      const suyas = (await alertas()).map(({ cuenta_id, detalle }) => [cuenta_id, (detalle as Fila).ordenes]).sort((a, b) => Number(a[1]) - Number(b[1]));
      assert.deepEqual(suyas, [[await cuentaDe(A), "1"], [await cuentaDe(B), "2"]]);
    });
  });

  await test("si el vendedor ya se desvinculó o se dio de baja, la alerta también sale una sola vez", async () => {
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      await db.query("UPDATE pagos_cuentas_vendedor SET cuenta_externa_id = 'acct_falso_nueva' WHERE user_id = $1", [B]);
      // Con su cuenta nueva sigue vendiendo: que esa conteste no quiere decir que la vieja volvió.
      await cobrada(proveedor, "acct_falso_nueva");
      await corre(proveedor, 3 * DIAS);
      await atender();
      await corre(proveedor, 4 * DIAS);
      assert.deepEqual(await alertas(), [await deLaCuenta("2", true)]);
    });
    await sinRastro(async () => {
      const { proveedor, suyas } = await unaCerrada();
      await db.query("UPDATE pagos_cuentas_vendedor SET cuenta_externa_id = NULL WHERE user_id = $1", [B]);
      await db.query("SELECT pagos_anonimizar_usuario($1)", [B]);
      await corre(proveedor, 3 * DIAS);
      await atender();
      await corre(proveedor, 4 * DIAS);
      const [alerta, ...mas] = await alertas();
      assert.deepEqual([alerta?.cuenta_id, alerta?.detalle, mas], [null, { motivo: "cuenta_sin_acceso", ordenes: "2" }, []]);
      assert.ok(suyas.includes(String(alerta?.orden_id)), "sin cuenta que enseñar, dice una de sus órdenes");
    });
  });

  await test("sin cuenta ni vendedor, si esa orden ya tiene otra alerta abierta, se cuelga de otra de sus órdenes", async () => {
    const sinVendedor = async (ocupadas: number): Promise<{ suyas: string[]; proveedor: ProveedorFalso }> => {
      const { proveedor, suyas } = await unaCerrada();
      await db.query("UPDATE pagos_cuentas_vendedor SET cuenta_externa_id = NULL WHERE user_id = $1", [B]);
      await db.query("SELECT pagos_anonimizar_usuario($1)", [B]);
      suyas.sort();
      for (const orden of suyas.slice(0, ocupadas))
        await db.query("SELECT pagos_alertar('inconsistencia', $1, NULL, $2)", [orden, { motivo: "otro_devuelto", capturado: 1 }]);
      await corre(proveedor, 3 * DIAS);
      return { suyas, proveedor };
    };
    const cerradas = async (): Promise<unknown[]> =>
      (await alertas()).filter((a) => (a.detalle as Fila).motivo === "cuenta_sin_acceso").map((a) => a.orden_id);
    await sinRastro(async () => {
      const { suyas, proveedor } = await sinVendedor(1);
      assert.deepEqual(await cerradas(), [suyas[1]]);
      await atender();
      await corre(proveedor, 3 * DIAS);
      assert.equal((await cerradas()).length, 1);
    });
    await sinRastro(async () => {
      const { suyas } = await sinVendedor(2);
      assert.equal((await alertas()).length, 2, "todas ocupadas: espera, sin tomar el lugar de «faltan por comparar»");
      await atender();
      await revisar();
      assert.deepEqual(await cerradas(), [suyas[0]]);
    });
  });

  await test("solo el servidor lo anota, y nadie más ve las fechas", async () => {
    await sinRastro(async () => {
      const orden = await cobrada(crearProveedorFalso(), CERRADA);
      const llamada = `SELECT pagos_anotar_sin_acceso('${orden}', true)`;
      for (const quien of [A, B, D]) await assert.rejects(() => actorDentro(quien, llamada), /permission denied for function/);
      await assert.rejects(() => rolDentro("anon", { "request.jwt.claim.role": "anon" }, llamada), /permission denied for function/);
      await rejectsHint(() => rolDentro("service_role", {}, llamada), "42501", "canal_de_servidor");
      for (const columna of ["sin_acceso_at", "sin_acceso_confirmado_at", "acceso_volvio_at"])
        await rejects(() => actorDentro(A, `SELECT ${columna} FROM ordenes_pago`), "42501");
      await rejectsHint(() => servicioDentro("SELECT pagos_anotar_sin_acceso($1)", [randomUUID()]), "PT404", "orden_no_disponible");
    });
  });

  await test("con la base de antes el trabajador nuevo sigue igual; se puede repetir, y su reversa deja lo de antes", async () => {
    const texto = await migration(MIGRACION);
    const DE_ANTES = await migration("20261231000900_pagos_comparacion_diaria.sql");
    const CAMBIA = ["pagos_revisar_latido", "pagos_avisar_de_alerta", "pagos_por_comparar", "pagos_anotar_comparacion"];
    const huellas = (): Promise<Fila[]> => filas(`SELECT proname, md5(replace(prosrc, chr(13), '')) AS md5 FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND proname = ANY($1) ORDER BY 1`, [[...CAMBIA, "pagos_anotar_sin_acceso"]]);
    await sinRastro(async () => {
      const { proveedor } = await unaCerrada();
      await corre(proveedor, 3 * DIAS);
      const [puestas, estaban] = [await huellas(), await alertas()];
      assert.equal(puestas.length, 5);
      await db.exec(texto);
      assert.deepEqual([await huellas(), await alertas()], [puestas, estaban]);
      await revisar();
      assert.deepEqual(await alertas(), estaban, "repetirla no olvida qué cuentas no dan acceso");

      await db.exec(await reversa(nombreReversa(MIGRACION)));
      for (const { proname, md5 } of await huellas()) {
        const [, cuerpo] = DE_ANTES.match(new RegExp(`FUNCTION public\\.${String(proname)}\\([^]*?AS \\$\\$([^]*?)\\$\\$;`)) ?? [];
        assert.equal(md5, await scalar("SELECT md5(replace($1, chr(13), ''))", [cuerpo]), String(proname));
      }
      assert.equal((await huellas()).length, 4);
      await corre(proveedor, 14);
      assert.deepEqual((await alertas()).at(-1), sinComparar("2"), "como antes");

      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
      await corre(proveedor, 2 * DIAS);
      assert.deepEqual((await alertas()).filter((a) => !a.atendida), [await deLaCuenta("2"), sinComparar("0")]);
    });
    await sinRastro(async () => {
      await db.exec(`CREATE OR REPLACE FUNCTION public.pagos_revisar_latido() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
        SET search_path = '' AS $$ BEGIN NULL; END $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.pagos_revisar_latido\(\) no es el revisado/);
    });
    await sinRastro(async () => {
      await assert.rejects(() => db.exec(texto.replaceAll("é", Buffer.from("é", "utf8").toString("latin1"))), /pagos: public\.pagos_\w+\(.*\) no quedo como debe/);
    });
    assert.doesNotMatch(texto, /drop|delete|truncate/i);
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
