/** La comparación de cada día de los pagos con el procesador (20261231000900), en PGlite: sin red, cuentas ni llaves reales.
 *
 * Se pierde un aviso del procesador y al día siguiente la orden queda bien, y las dos personas se enteran una sola vez. A
 * qué órdenes les toca y en qué orden, qué pasa si una falla, qué se avisa cuando algo no cuadra, y que se note si deja
 * de comparar. Corre sobre las migraciones reales del chat, la venta y los pagos (scripts/pagos-sql/base.ts), con el
 * trabajador de verdad y el procesador simulado.
 *
 *   pnpm exec tsx scripts/test-pagos-comparacion-diaria-sql.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { textoDeAlerta } from "../apps/web/lib/pagos/alertas";
import { crearProveedorFalso, type ProveedorFalso } from "../supabase/functions/_shared/pagos/proveedor-falso.ts";
import type { ContracargoNormalizado, PagoNormalizado } from "../supabase/functions/_shared/pagos/tipos.ts";
import {
  A, B, D, NOMBRES, actorDentro, chat, cuentaPiloto, cuentaPruebas, db, en, hace, migracionesPagos, migration, montarBase,
  nombreReversa, nuevaVenta, ordenDentro, quitarLoDeDespues, rejects, rejectsHint, reversa, rolDentro, scalar, servicioDentro, sinRastro,
  test,
} from "./pagos-sql/base";
import { pasadaDelTrabajador } from "./pagos-sql/t04-servicio";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231000900_pagos_comparacion_diaria.sql";
const DIAS = 24;
/** Lo que cuesta la venta de las pruebas, en centavos. */
const MONTO = 15_000;
const COBRADO: PagoNormalizado = {
  estado: "capturado", capturable: 0, capturado: MONTO, reembolsado: 0, tresDS: "authenticated", captureBefore: null, porVencimiento: false,
};

type Fila = Record<string, unknown>;
type Compra = { orden: string; pago: string };
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];

/** Pasan las horas. `now()` no avanza dentro de una prueba: se recorren hacia atrás todas las fechas de los pagos. */
async function pasan(horas: number): Promise<void> {
  const tablas = await filas(`SELECT table_name AS tabla, string_agg(quote_ident(column_name) || ' = ' || quote_ident(column_name)
      || ' - $1::interval', ', ') AS cambios
    FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp with time zone'
     AND table_name IN ('ordenes_pago', 'pagos_operaciones', 'pagos_contracargos', 'pagos_alertas', 'pagos_eventos') GROUP BY 1`);
  assert.equal(tablas.length, 5);
  for (const { tabla, cambios } of tablas) await db.query(`UPDATE ${tabla} SET ${cambios}`, [`${horas} hours`]);
}

const nuevoPago = (): string => `pi_falso_${randomUUID()}`;
const pagoDe = (orden: string): Promise<string> => scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id = $1", [orden]);
const seComparo = (orden: string): Promise<boolean> => scalar("SELECT comparada_at IS NOT NULL FROM ordenes_pago WHERE id = $1", [orden]);
/** Una orden cobrada hace tantas horas, puesta tal cual. Sin chat, para poder tener varias. */
const cobradaHace = async (horas: number, extra: Fila = {}): Promise<string> => ordenDentro(await nuevaVenta(), "cobrada",
  { cobrada_at: hace(horas), cerrada_at: hace(horas), actualizada_at: hace(horas), ...extra });
const disputa = (estado: ContracargoNormalizado["estado"], id = "dp_falso_1"): ContracargoNormalizado =>
  ({ id, monto: MONTO, motivo: "fraudulent", estado, fechaLimite: null });

/** Una compra de A a B, en su chat, que el trabajador de verdad ya cobró en el procesador simulado. */
async function compraCobrada(proveedor: ProveedorFalso): Promise<Compra> {
  const orden = await ordenDentro(await nuevaVenta({ chat }), "captura_pendiente");
  const pago = await pagoDe(orden);
  proveedor.fijarPago(pago, { estado: "requiere_captura", capturable: MONTO, tresDS: "authenticated" });
  await mover(proveedor, orden, "capturar");
  assert.deepEqual(await comoEsta(orden), ["cobrada", MONTO, 0]);
  return { orden, pago };
}
/** VICINO pide un movimiento y el trabajador lo hace. */
async function mover(proveedor: ProveedorFalso, orden: string, tipo: string): Promise<void> {
  await db.query("INSERT INTO pagos_operaciones (orden_id, tipo, monto) VALUES ($1, $2, $3)", [orden, tipo, MONTO]);
  assert.equal((await pasadaDelTrabajador(proveedor)).datos.operaciones, 1);
}

const comoEsta = async (orden: string): Promise<unknown[]> => Object.values(
  (await filas("SELECT estado, monto_capturado, monto_reembolsado FROM ordenes_pago WHERE id = $1", [orden]))[0] ?? {});
const alertasDe = (orden: string): Promise<Fila[]> =>
  filas("SELECT tipo, detalle FROM pagos_alertas WHERE orden_id = $1 ORDER BY creada_at, tipo", [orden]);
const diferencias = async (orden: string): Promise<unknown[]> =>
  (await alertasDe(orden)).filter(({ tipo }) => tipo === "inconsistencia").map(({ detalle }) => detalle);
const atender = async (): Promise<void> => {
  for (const { id } of await filas("SELECT id FROM pagos_alertas WHERE atendida_at IS NULL"))
    await servicioDentro("SELECT pagos_atender_alerta($1, $2, 'revisada en la prueba')", [D, id]);
};

/** Todos los avisos de la orden y a quién le llega cada uno: el mensaje del chat le suena a la otra persona. */
const avisosDe = async (orden: string): Promise<string[]> => (await filas(`SELECT m.message_type AS aviso, 'chat' AS por,
      CASE m.autor_id WHEN c.comprador_id THEN c.vendedor_id ELSE c.comprador_id END AS para
    FROM messages m JOIN chats c ON c.id = m.chat_id JOIN ordenes_pago o ON o.sale_confirmation_id = m.sale_confirmation_id
   WHERE o.id = $1::uuid AND m.message_type LIKE 'pago%'
  UNION ALL SELECT data ->> 'aviso', 'campana', user_id FROM notifications
   WHERE tipo = 'aviso_de_pago' AND data ->> 'orden_id' = $1::text`, [orden]))
  .map(({ aviso, por, para }) => `${aviso}: ${por} de ${NOMBRES[String(para)]}`).sort();
/** Si A compra y B vende, a quién le toca por el chat y a quién por la campana. */
const LLEGA: Readonly<Record<string, readonly [chat: string, campana: string]>> = {
  pago_cobrado: ["A", "B"], pago_en_revision: ["A", "B"], pago_contracargo_abierto: ["B", "A"], pago_contracargo: ["B", "A"],
};
const unaVez = (...avisos: string[]): string[] =>
  avisos.flatMap((aviso) => [`${aviso}: chat de ${LLEGA[aviso]?.[0]}`, `${aviso}: campana de ${LLEGA[aviso]?.[1]}`]).sort();
const comoQueda = async (orden: string): Promise<unknown[]> => [await comoEsta(orden), await avisosDe(orden), await alertasDe(orden)];

const anotar = (orden: string, pago: Partial<PagoNormalizado> = {}, contracargos: ContracargoNormalizado[] = []): Promise<string | null> =>
  servicioDentro("SELECT pagos_anotar_comparacion($1, $2, $3)", [orden, JSON.stringify({ ...COBRADO, ...pago }), JSON.stringify(contracargos)]);
/** La revisión que la base corre cada 5 minutos, y las alertas que quedan. */
const revisar = async (): Promise<Fila[]> => {
  await db.query("SELECT pagos_revisar_latido()");
  return filas("SELECT orden_id, cuenta_id, detalle FROM pagos_alertas WHERE tipo = 'inconsistencia' ORDER BY creada_at");
};
const sinComparar = (ordenes: string): Fila => ({ orden_id: null, cuenta_id: null, detalle: { motivo: "sin_comparar", ordenes } });
const suenan = (titulo: string): Promise<number> => scalar("SELECT count(*)::int FROM notifications WHERE titulo = $1", [titulo]);
const tomar = async (limite: number | null): Promise<string[]> =>
  (await servicioDentro("SELECT pagos_tomar_comparaciones($1)", [limite]) as Fila[]).map(({ orden_id }) => String(orden_id));

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();
  const texto = await migration(MIGRACION);

  await test("se pierden el aviso de una devolución y el de una disputa: al día siguiente todo queda bien y se enteran una vez", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const [devuelta, disputada] = [await compraCobrada(proveedor), await compraCobrada(proveedor)];
      // El vendedor devuelve una parte desde su panel y el banco abre una disputa por la otra compra. No llega ningún aviso.
      proveedor.fijarPago(devuelta.pago, { reembolsado: 4_000 });
      proveedor.fijarContracargo("dp_falso_1", disputa("abierto"), disputada.pago);
      await pasan(23);
      const preguntas = proveedor.llamadas.length;
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 0);
      assert.equal(proveedor.llamadas.length, preguntas, "todavía no les toca");

      await pasan(2);
      const { datos, avisos } = await pasadaDelTrabajador(proveedor);
      assert.equal(datos.comparadas, 2);
      assert.deepEqual(avisos.map(([alerta, ids]) => [alerta, ids.orden_id]).sort(),
        [["contracargo", disputada.orden], ["fuera_de_banda", devuelta.orden]]);
      const quedan = async () => [await comoQueda(devuelta.orden), await comoQueda(disputada.orden)];
      const bien = [
        [["en_disputa", MONTO, 4_000], unaVez("pago_cobrado", "pago_en_revision"),
          [{ tipo: "fuera_de_banda", detalle: { evento: "reembolso_fuera_de_banda" } }]],
        [["en_disputa", MONTO, 0], unaVez("pago_cobrado", "pago_contracargo_abierto"),
          [{ tipo: "contracargo", detalle: { estado: "abierto" } }]],
      ];
      assert.deepEqual(await quedan(), bien);

      // Se comparan cada día, y de lo mismo no se vuelve a avisar.
      for (const dia of ["el tercer día", "el cuarto"]) {
        await pasan(25);
        const otra = await pasadaDelTrabajador(proveedor);
        assert.deepEqual([otra.datos.comparadas, otra.avisos], [2, []], dia);
        assert.deepEqual(await quedan(), bien, dia);
      }
      // Tampoco si los avisos perdidos llegan por fin.
      for (const [tipo, objeto, contracargo] of [
        ["reembolso.creado", devuelta.pago, null], ["contracargo.abierto", disputada.pago, "dp_falso_1"],
      ] as const)
        await servicioDentro("SELECT pagos_registrar_evento('falso', $1, $2, 'acct_falso_B', $3, $4, false)",
          [`evt_${tipo}`, tipo, objeto, contracargo]);
      await pasan(1);
      const tarde = await pasadaDelTrabajador(proveedor);
      assert.deepEqual([tarde.datos.eventos, tarde.avisos], [2, []]);
      assert.deepEqual(await quedan(), bien, "llegaron tarde");
    });
  });

  await test("también se entera del resultado de la disputa, aunque el banco tarde más de 120 días", async () => {
    for (const [resultado, queda] of [["ganado", ["cobrada", MONTO, 0]], ["perdido", ["reembolsada", MONTO, MONTO]]] as const)
      await sinRastro(async () => {
        const proveedor = crearProveedorFalso();
        const { orden, pago } = await compraCobrada(proveedor);
        proveedor.fijarContracargo("dp_falso_1", disputa("abierto"), pago);
        await pasan(25);
        await pasadaDelTrabajador(proveedor);
        await pasan(130 * DIAS);
        proveedor.fijarContracargo("dp_falso_1", disputa(resultado));
        const { avisos } = await pasadaDelTrabajador(proveedor);
        assert.deepEqual(avisos, [["contracargo", { orden_id: orden }]], resultado);
        assert.deepEqual(await comoEsta(orden), queda);
        assert.deepEqual(await avisosDe(orden), unaVez("pago_cobrado", "pago_contracargo_abierto", "pago_contracargo"));
        // Ganada, ya no hay nada que esperar. Perdida es dinero devuelto, y eso todavía puede cambiar.
        await pasan(25);
        assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, resultado === "perdido" ? 1 : 0, resultado);
      });
    // Se perdieron los dos avisos: el de la disputa y el de que la ganó quien compró.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const { orden, pago } = await compraCobrada(proveedor);
      proveedor.fijarContracargo("dp_falso_1", disputa("perdido"), pago);
      for (const _ of ["al día siguiente", "y al otro"]) {
        await pasan(25);
        assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 1);
        assert.deepEqual(await comoQueda(orden), [["reembolsada", MONTO, MONTO], unaVez("pago_cobrado", "pago_contracargo"),
          [{ tipo: "contracargo", detalle: { estado: "perdido" } }]]);
      }
    });
  });

  await test("les toca a las que todavía pueden cambiar por fuera, una vez al día", async () => {
    await sinRastro(async () => {
      const cobro = (horas: number, extra: Fila = {}): Fila => ({ cobrada_at: hace(horas), cerrada_at: hace(horas), ...extra });
      const cierre = (horas: number, pago: string | null = nuevoPago()): Fila =>
        ({ pago_externo_id: pago, creada_at: hace(horas + 1), cerrada_at: hace(horas) });
      const apartada = { creada_at: hace(49), autorizada_at: hace(48) };
      const casos: readonly (readonly [toca: boolean, caso: string, estado: string, extra: Fila, contracargo?: string])[] = [
        [true, "cobrada ayer", "cobrada", cobro(25)],
        [false, "cobrada hace menos de un día", "cobrada", cobro(23)],
        [true, "cobrada hace 119 días", "cobrada", cobro(119 * DIAS)],
        [false, "cobrada hace 121 días", "cobrada", cobro(121 * DIAS)],
        [true, "comparada ayer", "cobrada", cobro(72, { comparada_at: hace(25) })],
        [false, "comparada hoy", "cobrada", cobro(72, { comparada_at: hace(23) })],
        [true, "devuelta en parte", "cobrada", cobro(48, { monto_reembolsado: 4_000 })],
        [true, "devuelta completa", "reembolsada", cobro(48)],
        [true, "devuelta hace 79 días, de un cobro de hace 200", "reembolsada", cobro(200 * DIAS, { cerrada_at: hace(79 * DIAS) })],
        [false, "devuelta hace 81 días, de un cobro de hace 200", "reembolsada", cobro(200 * DIAS, { cerrada_at: hace(81 * DIAS) })],
        [true, "devuelta en parte hace 79 días, de un cobro de hace 200", "cobrada",
          cobro(200 * DIAS, { monto_reembolsado: 4_000, cerrada_at: hace(79 * DIAS) })],
        [false, "cerrada ayer sin devolver nada, de un cobro de hace 200 días", "cobrada", cobro(200 * DIAS, { cerrada_at: hace(25) })],
        [true, "en revisión, sin cobro y de hace mucho", "en_disputa", { autorizada_at: hace(200 * DIAS) }],
        [true, "con una disputa sin resultado, aunque pasen los 120 días", "reembolsada", cobro(200 * DIAS), "abierto"],
        [false, "con una disputa ya resuelta, de hace 200 días", "reembolsada", cobro(200 * DIAS), "ganado"],
        [true, "cancelada hace 6 días", "cancelada", cierre(6 * DIAS)],
        [false, "cancelada hace 8 días", "cancelada", cierre(8 * DIAS)],
        [true, "vencida hace 6 días", "expirada", cierre(6 * DIAS)],
        [false, "cancelada sin haber llegado a pagar", "cancelada", cierre(48, null)],
        [false, "sin pagar todavía", "pendiente_pago", { pago_externo_id: nuevoPago(), creada_at: hace(48) }],
        [false, "apartada", "autorizada", apartada],
        [false, "por cobrar", "captura_pendiente", apartada],
        [false, "con el cobro rechazado", "captura_fallida", apartada],
      ];
      const nombres = new Map<string, string>();
      for (const [, caso, estado, extra, contracargo] of casos) {
        const orden = await ordenDentro(await nuevaVenta(), estado, extra);
        nombres.set(orden, caso);
        if (contracargo) await db.query(`INSERT INTO pagos_contracargos (orden_id, proveedor, contracargo_externo_id, estado)
          VALUES ($1, 'falso', $2, $3)`, [orden, `dp_${orden}`, contracargo]);
      }
      const lesToca = casos.filter(([toca]) => toca).map(([, caso]) => caso).sort();
      assert.deepEqual((await tomar(100)).map((orden) => nombres.get(orden)).sort(), lesToca);
    });
  });

  await test("una devolución que falla tarde también se nota, aunque el cobro sea de hace más de 120 días", async () => {
    const resolver = (orden: string, resultado: string): Promise<unknown> =>
      servicioDentro("SELECT pagos_resolver_disputa($1, $2, $3, 'resuelta en la prueba', NULL)", [D, orden, resultado]);
    const SE_DEVUELVE: Readonly<Record<string, (p: ProveedorFalso, compra: Compra) => Promise<unknown>>> = {
      "la pide VICINO el día 110": async (p, { orden }) => {
        await pasan(110 * DIAS);
        await mover(p, orden, "reembolsar");
      },
      "la hace el vendedor desde su panel el día 110": async (p, { orden, pago }) => {
        await pasan(110 * DIAS);
        p.fijarPago(pago, { reembolsado: 4_000 });
        await pasadaDelTrabajador(p);
        await resolver(orden, "sin_efecto");
      },
      "termina así una revisión de más de 120 días": async (p, { orden, pago }) => {
        p.fijarPago(pago, { reembolsado: 4_000 });
        await pasan(25);
        await pasadaDelTrabajador(p);
        await pasan(121 * DIAS);
        await resolver(orden, "reembolso_total");
        await pasadaDelTrabajador(p);
      },
    };
    for (const [caso, devolver] of Object.entries(SE_DEVUELVE))
      await sinRastro(async () => {
        const proveedor = crearProveedorFalso();
        const compra = await compraCobrada(proveedor);
        await devolver(proveedor, compra);
        assert.ok(["cobrada", "reembolsada"].includes(String((await comoEsta(compra.orden))[0])), caso);
        // Lo más que tarda en fallar: 45 días sin saldo, y 30 más para que el banco la regrese.
        await pasan(75 * DIAS);
        proveedor.fijarPago(compra.pago, { reembolsado: 0 });
        const { datos, avisos } = await pasadaDelTrabajador(proveedor);
        assert.deepEqual([datos.comparadas, avisos], [1, [["inconsistencia", { orden_id: compra.orden }]]], caso);
        assert.deepEqual(await diferencias(compra.orden),
          [{ motivo: "otro_devuelto", estado_pago: "capturado", capturado: MONTO, reembolsado: 0 }], caso);
        await pasan(6 * DIAS);
        assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 0, `${caso}: no se compara para siempre`);
      });
  });

  await test("primero las que llevan más tiempo, y la que ya se tomó no se repite en seis horas", async () => {
    await sinRastro(async () => {
      const [segunda, primera, tercera] = [await cobradaHace(72), await cobradaHace(96), await cobradaHace(48)];
      assert.deepEqual(await servicioDentro("SELECT pagos_tomar_comparaciones(1)"),
        [{ orden_id: primera, proveedor: "falso", cuenta_externa_id: "acct_falso_B", pago_externo_id: await pagoDe(primera) }]);
      assert.deepEqual(await tomar(20), [segunda, tercera]);
      assert.deepEqual(await tomar(20), []);
      await pasan(5);
      assert.deepEqual(await tomar(20), []);
      await pasan(2);
      assert.deepEqual(await tomar(2), [primera, segunda]);
    });
    // Cuántas a la vez: 20 si no se dice, y nunca más de 100 ni menos de una.
    await sinRastro(async () => {
      for (let i = 0; i < 122; i++) await cobradaHace(48);
      assert.deepEqual([(await tomar(1000)).length, (await tomar(null)).length, (await tomar(0)).length], [100, 20, 1]);
    });
  });

  await test("la que falla no detiene a las demás ni se intenta cada minuto", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const [falla, ...buenas] = [await cobradaHace(96), await cobradaHace(72), await cobradaHace(48)];
      for (const orden of buenas) proveedor.fijarPago(await pagoDe(orden), COBRADO);
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 2);
      assert.deepEqual([await seComparo(falla), ...await Promise.all(buenas.map(seComparo))], [false, true, true]);
      const preguntas = proveedor.llamadas.length;
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 0);
      assert.equal(proveedor.llamadas.length, preguntas);
      // El procesador ya contesta por ella.
      proveedor.fijarPago(await pagoDe(falla), COBRADO);
      await pasan(7);
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 1);
      assert.equal(await seComparo(falla), true);
    });
  });

  await test("si todo cuadra solo queda anotado que se comparó", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const { orden } = await compraCobrada(proveedor);
      await pasan(25);
      const suya = () => filas(`SELECT to_jsonb(o) - 'comparada_at' - 'comparacion_tomada_at' AS orden,
        (SELECT count(*)::int FROM ordenes_historial h WHERE h.orden_id = o.id) AS movimientos FROM ordenes_pago o WHERE o.id = $1`, [orden]);
      const antes = await suya();
      const { datos, avisos } = await pasadaDelTrabajador(proveedor);
      assert.deepEqual([datos.comparadas, avisos, await seComparo(orden)], [1, [], true]);
      assert.deepEqual(await suya(), antes);
      assert.deepEqual([await avisosDe(orden), await alertasDe(orden)], [unaVez("pago_cobrado"), []]);
    });
    // El procesador no cuenta como devuelto lo que se pierde en el banco, y la que está en revisión puede seguir apartada.
    const cuadran: readonly (readonly [caso: string, estado: string, pago: Partial<PagoNormalizado>, perdido?: number | null])[] = [
      ["devuelta en parte, y después perdida completa en el banco", "reembolsada", { reembolsado: 4_000 }, MONTO],
      ["perdida en el banco, sin decir cuánto", "reembolsada", {}, null],
      ["en revisión y todavía apartada", "en_disputa", { estado: "requiere_captura", capturable: MONTO, capturado: 0 }],
    ];
    for (const [caso, estado, pago, perdido] of cuadran)
      await sinRastro(async () => {
        const orden = await ordenDentro(await nuevaVenta(), estado, { actualizada_at: hace(48) });
        if (perdido !== undefined) await db.query(`INSERT INTO pagos_contracargos (orden_id, proveedor, contracargo_externo_id, monto, estado)
          VALUES ($1, 'falso', 'dp_falso_1', $2, 'perdido')`, [orden, perdido]);
        assert.deepEqual([await anotar(orden, pago), await seComparo(orden), await diferencias(orden)], [null, true, []], caso);
      });
  });

  await test("si algo no cuadra sale una alerta, y de lo mismo no sale otra aunque la atiendan", async () => {
    const DIFERENCIAS: Readonly<Record<string, readonly [detalle: Fila, preparar: (p: ProveedorFalso) => Promise<Compra>]>> = {
      // Se devolvió, y días después el banco rechazó la devolución.
      otro_devuelto: [{ estado_pago: "capturado", capturado: MONTO, reembolsado: 0 }, async (p) => {
        const compra = await compraCobrada(p);
        await mover(p, compra.orden, "reembolsar");
        assert.deepEqual(await comoEsta(compra.orden), ["reembolsada", MONTO, MONTO]);
        p.fijarPago(compra.pago, { reembolsado: 0 });
        return compra;
      }],
      otro_cobrado: [{ estado_pago: "capturado", capturado: MONTO - 1_000, reembolsado: 0 }, async (p) => {
        const compra = await compraCobrada(p);
        p.fijarPago(compra.pago, { capturado: MONTO - 1_000 });
        return compra;
      }],
      // Se anuló, y el procesador dice que sigue apartado.
      sigue_apartado: [{ estado_pago: "requiere_captura", capturado: 0, reembolsado: 0 }, async (p) => {
        const pago = nuevoPago();
        const orden = await ordenDentro(await nuevaVenta(), "cancelada", { pago_externo_id: pago });
        p.fijarPago(pago, { estado: "requiere_captura", capturable: MONTO });
        await mover(p, orden, "anular");
        p.fijarPago(pago, { estado: "requiere_captura", capturable: MONTO });
        return { orden, pago };
      }],
      // El banco le dio la razón a quien compró, y después cambió de opinión.
      otra_disputa: [{ estado_pago: "capturado", capturado: MONTO, reembolsado: 0, estado: "ganado" }, async (p) => {
        const compra = await compraCobrada(p);
        p.fijarContracargo("dp_falso_1", disputa("perdido"), compra.pago);
        await pasan(25);
        await pasadaDelTrabajador(p);
        assert.deepEqual(await comoEsta(compra.orden), ["reembolsada", MONTO, MONTO]);
        p.fijarContracargo("dp_falso_1", disputa("ganado"));
        return compra;
      }],
    };
    for (const [motivo, [detalle, preparar]] of Object.entries(DIFERENCIAS))
      await sinRastro(async () => {
        const proveedor = crearProveedorFalso();
        const { orden, pago } = await preparar(proveedor);
        const estaba = await comoEsta(orden);
        const esperada = { motivo, ...detalle };
        await pasan(25);
        assert.deepEqual((await pasadaDelTrabajador(proveedor)).avisos, [["inconsistencia", { orden_id: orden }]], motivo);
        assert.deepEqual([await diferencias(orden), await comoEsta(orden)], [[esperada], estaba], motivo);
        for (const paso of ["al otro día", "ya atendida", "y al siguiente"]) {
          await pasan(25);
          const { datos, avisos } = await pasadaDelTrabajador(proveedor);
          assert.deepEqual([datos.comparadas, avisos, await diferencias(orden)], [1, [], [esperada]], `${motivo}, ${paso}`);
          await atender();
        }
        // Si cambia, es otra cosa; y si después regresa a lo de antes, también.
        if (motivo !== "otro_devuelto") return;
        const otra = { ...esperada, reembolsado: 1_000 };
        for (const [reembolsado, quedan] of [[1_000, [esperada, otra]], [0, [esperada, otra, esperada]]] as const) {
          proveedor.fijarPago(pago, { reembolsado });
          await pasan(25);
          await pasadaDelTrabajador(proveedor);
          assert.deepEqual(await diferencias(orden), quedan);
          await atender();
        }
      });
  });

  await test("si la diferencia se arregla y vuelve a pasar sale otra alerta, y esa tampoco se repite", async () => {
    const falla: Fila = { motivo: "otro_devuelto", estado_pago: "capturado", capturado: MONTO, reembolsado: 0 };
    const { titulo } = textoDeAlerta("inconsistencia", falla);
    for (const seAtiende of ["al salir", "cuando ya cuadra"])
      await sinRastro(async () => {
        const proveedor = crearProveedorFalso();
        const { orden, pago } = await compraCobrada(proveedor);
        await mover(proveedor, orden, "reembolsar");
        /** Al día siguiente, con esto devuelto: si avisa, cuántas alertas van y cuántas han sonado. */
        const alOtroDia = async (reembolsado: number): Promise<[avisa: boolean, alertas: number, suenan: number]> => {
          proveedor.fijarPago(pago, { reembolsado });
          await pasan(25);
          const { avisos } = await pasadaDelTrabajador(proveedor);
          return [avisos.length > 0, (await diferencias(orden)).length, await suenan(titulo)];
        };
        assert.deepEqual(await alOtroDia(0), [true, 1, 1], "el banco regresó la devolución");
        if (seAtiende === "al salir") await atender();
        assert.deepEqual(await alOtroDia(MONTO), [false, 1, 1], "se hizo otra vez");
        await atender();
        assert.deepEqual(await alOtroDia(0), [true, 2, 2], `la regresó de nuevo, y la primera se atendió ${seAtiende}`);
        assert.deepEqual((await diferencias(orden)).at(-1), falla);
        await atender();
        assert.deepEqual(await alOtroDia(0), [false, 2, 2], "sigue igual que ayer");
      });
    // Las que abre otra parte del sistema por la misma orden no cuentan, y se quedan como estaban.
    await sinRastro(async () => {
      const orden = await cobradaHace(48);
      const ajena = { motivo: "vencimiento_fallido" };
      assert.equal(await anotar(orden, { reembolsado: 1_000 }), "inconsistencia");
      await atender();
      await pasan(1);
      await db.query("SELECT pagos_alertar('inconsistencia', $1, NULL, $2)", [orden, JSON.stringify(ajena)]);
      await atender();
      assert.equal(await anotar(orden, { reembolsado: 1_000 }), null, "la última suya dice lo mismo");
      assert.equal(await anotar(orden), null);
      assert.deepEqual((await diferencias(orden)).at(-1), ajena);
    });
  });

  await test("no juzga la que se acaba de mover ni la que tiene un movimiento en camino: lo leído puede ser de antes", async () => {
    const minutos = (n: number): string => hace(n / 60);
    const operacion = (orden: string, estado: string, resuelta: string | null) => db.query(
      "INSERT INTO pagos_operaciones (orden_id, tipo, monto, estado, resuelta_at) VALUES ($1, 'reembolsar', 1000, $2, $3)", [orden, estado, resuelta]);
    const conDisputa = (orden: string, actualizado: string) => db.query(`INSERT INTO pagos_contracargos
      (orden_id, proveedor, contracargo_externo_id, monto, estado, actualizado_at) VALUES ($1, 'falso', $2, 100, 'abierto', $3)`,
      [orden, orden, actualizado]);
    const casos: readonly (readonly [caso: string, juzga: boolean, preparar: (orden: string) => Promise<unknown>])[] = [
      ["recién movida", false, (o) => db.query("UPDATE ordenes_pago SET actualizada_at = $2 WHERE id = $1", [o, minutos(9)])],
      ["movida hace rato", true, (o) => db.query("UPDATE ordenes_pago SET actualizada_at = $2 WHERE id = $1", [o, minutos(11)])],
      ["con uno pendiente", false, (o) => operacion(o, "pendiente", null)],
      ["con uno recién hecho", false, (o) => operacion(o, "ok", minutos(9))],
      ["con uno hecho hace rato", true, (o) => operacion(o, "ok", minutos(11))],
    ];
    for (const [caso, juzga, preparar] of casos)
      await sinRastro(async () => {
        const orden = await cobradaHace(48);
        await preparar(orden);
        assert.equal(await anotar(orden, { reembolsado: 1_000 }), juzga ? "inconsistencia" : null, caso);
        assert.deepEqual([await seComparo(orden), (await diferencias(orden)).length], [true, juzga ? 1 : 0], caso);
      });
    for (const [hechaHace, juzga] of [[9, false], [11, true]] as const)
      await sinRastro(async () => {
        const orden = await cobradaHace(48);
        await conDisputa(orden, minutos(hechaHace));
        assert.equal(await anotar(orden, {}, [disputa("ganado", orden)]), juzga ? "inconsistencia" : null, `disputa de hace ${hechaHace} minutos`);
      });
  });

  await test("si deja de comparar sale una sola alerta a los dos días, y otra al día siguiente de atenderla", async () => {
    // También si hoy nadie puede vender: lo ya cobrado puede cambiar.
    for (const habilitado of [true, false])
      await sinRastro(async () => {
        await cuentaPiloto({ habilitado });
        const [, , laPrimera] = [await cobradaHace(27), await cobradaHace(37), await cobradaHace(47)];
        assert.deepEqual(await revisar(), []);
        await pasan(2);
        assert.deepEqual(await revisar(), [sinComparar("1")]);
        await pasan(24);
        assert.deepEqual(await revisar(), [sinComparar("3")], "es la misma alerta, y dice que ya son tres");
        const { titulo, paso } = textoDeAlerta("inconsistencia", sinComparar("3").detalle);
        assert.deepEqual(await filas("SELECT user_id, titulo, mensaje FROM notifications WHERE titulo = $1", [titulo]),
          [{ user_id: D, titulo, mensaje: paso }], "sonó una vez, y lo que suena es lo que explica la página");
        await atender();
        await db.query("UPDATE ordenes_pago SET comparada_at = now() WHERE id = $1", [laPrimera]);
        await pasan(23);
        assert.deepEqual(await revisar(), [sinComparar("3")], "la atendida se queda con su número");
        await pasan(2);
        assert.deepEqual(await revisar(), [sinComparar("3"), sinComparar("2")]);
        assert.equal(await suenan(titulo), 2);
      });
    // Comparándolas, no.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      await compraCobrada(proveedor);
      for (const _ of [1, 2, 3]) {
        await pasan(30);
        assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 1);
        assert.deepEqual(await revisar(), []);
      }
      await pasan(47);
      assert.deepEqual(await revisar(), []);
      await pasan(2);
      assert.deepEqual(await revisar(), [sinComparar("1")]);
      // Al ponerse al corriente, la que sigue abierta también lo dice.
      await pasadaDelTrabajador(proveedor);
      assert.deepEqual(await revisar(), [sinComparar("0")]);
    });
  });

  await test("la que acaba de entrar a la lista no cuenta como atrasada, aunque la orden sea vieja", async () => {
    const reclamar = (orden: string): Promise<unknown> =>
      actorDentro(A, "SELECT abrir_reclamo_orden($1, 'no_recibido', 'No me lo entregaron todavía')", [orden]);
    /** El aviso del banco, como lo aplica el webhook. */
    const disputar = async (orden: string): Promise<unknown> => servicioDentro("SELECT aplicar_evento_pago($1)", [JSON.stringify({
      tipo: "contracargo.abierto", proveedor: "falso", cuentaExternaId: "acct_falso_B", pagoExternoId: await pagoDe(orden),
      pago: null, contracargo: disputa("abierto"), cuenta: null })]);
    const vieja = { creada_at: hace(131 * DIAS), autorizada_at: hace(131 * DIAS), cobrada_at: hace(130 * DIAS), comparada_at: hace(10 * DIAS) };
    const ENTRAN: readonly (readonly [caso: string, estado: string, extra: Fila, entra: (orden: string) => Promise<unknown>, queda: string])[] = [
      ["un reclamo a las 50 horas del apartado", "autorizada", { creada_at: hace(50), autorizada_at: hace(50), actualizada_at: hace(50),
        entregar_antes_de: en(22), vence_autorizacion_at: en(46) }, reclamar, "en_disputa"],
      ["una disputa a los 130 días del cobro", "cobrada",
        { ...vieja, cerrada_at: hace(130 * DIAS), actualizada_at: hace(130 * DIAS) }, disputar, "en_disputa"],
      // Aquí la orden no se mueve: lo único nuevo es la disputa.
      ["una disputa a los 130 días, de una ya devuelta", "reembolsada",
        { ...vieja, cerrada_at: hace(100 * DIAS), actualizada_at: hace(100 * DIAS) }, disputar, "reembolsada"],
    ];
    for (const [caso, estado, extra, entra, queda] of ENTRAN)
      await sinRastro(async () => {
        const orden = await ordenDentro(await nuevaVenta({ chat }), estado, extra);
        const enLista = (): Promise<number> => scalar("SELECT count(*)::int FROM pagos_por_comparar() WHERE orden_id = $1", [orden]);
        assert.deepEqual([await enLista(), await revisar()], [0, []], caso);
        await entra(orden);
        assert.deepEqual([await enLista(), (await comoEsta(orden))[0], await revisar()], [1, queda, []], caso);
        await pasan(47);
        assert.deepEqual(await revisar(), [], caso);
        // Pero si de verdad no se compara, sí.
        await pasan(2);
        assert.deepEqual(await revisar(), [sinComparar("1")], caso);
      });
  });

  await test("con la base de antes el trabajador no compara y lo demás sale igual; al ponerla al día, compara", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const { orden, pago } = await compraCobrada(proveedor);
      proveedor.fijarPago(pago, { reembolsado: 4_000 });
      await pasan(25);
      const vencida = await ordenDentro(await nuevaVenta(), "autorizada", { entregar_antes_de: hace(1) });
      proveedor.fijarPago(await pagoDe(vencida), { estado: "requiere_captura", capturable: MONTO });
      await quitarLoDeDespues(MIGRACION);
      await db.exec(await reversa(nombreReversa(MIGRACION)));
      const { datos, avisos } = await pasadaDelTrabajador(proveedor);
      assert.deepEqual([datos, avisos], [{ eventos: 0, operaciones: 1, vencidas: 1, comparadas: 0 }, []]);
      assert.deepEqual([await comoEsta(orden), await comoEsta(vencida)], [["cobrada", MONTO, 0], ["cancelada", 0, 0]]);
      assert.equal(proveedor.pago(await pagoDe(vencida))?.estado, "anulado");
      assert.deepEqual(await scalar("SELECT detalle FROM pagos_latido"), { eventos: 0, operaciones: 1, vencidas: 1 });

      await db.exec(texto);
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.comparadas, 1);
      assert.deepEqual(await comoEsta(orden), ["en_disputa", MONTO, 4_000]);
    });
  });

  await test("solo el servidor compara, y nadie más ve cuándo se hizo", async () => {
    await sinRastro(async () => {
      const orden = await cobradaHace(48);
      const [tomarUna, anotarUna] = ["SELECT pagos_tomar_comparaciones(1)", `SELECT pagos_anotar_comparacion('${orden}', '{}')`];
      const internas = ["SELECT count(*) FROM pagos_por_comparar()", "SELECT pagos_revisar_latido()"];
      // Por el permiso, y no porque la función pregunte por el canal: ni siquiera entran.
      const sinPermiso = (llamar: () => Promise<unknown>): Promise<void> => assert.rejects(llamar, /permission denied for function/);
      for (const llamada of [tomarUna, anotarUna, ...internas]) {
        for (const quien of [A, B, D]) await sinPermiso(() => actorDentro(quien, llamada));
        await sinPermiso(() => rolDentro("anon", { "request.jwt.claim.role": "anon" }, llamada));
      }
      for (const llamada of internas) await sinPermiso(() => servicioDentro(llamada));
      for (const llamada of [tomarUna, anotarUna])
        await rejectsHint(() => rolDentro("service_role", {}, llamada), "42501", "canal_de_servidor");
      for (const columna of ["comparada_at", "comparacion_tomada_at"])
        await rejects(() => actorDentro(A, `SELECT ${columna} FROM ordenes_pago`), "42501");
      assert.equal(await actorDentro(A, "SELECT estado FROM ordenes_pago WHERE id = $1", [orden]), "cobrada");
      assert.equal(await scalar("SELECT comparacion_tomada_at IS NULL AND comparada_at IS NULL FROM ordenes_pago WHERE id = $1", [orden]), true);
    });
  });

  await test("lo que no se entiende no se anota como comparado", async () => {
    await sinRastro(async () => {
      const orden = await cobradaHace(48);
      const bueno = JSON.stringify(COBRADO);
      for (const [pago, contracargos] of [
        [null, "[]"], ["{}", "[]"], [JSON.stringify({ ...COBRADO, capturado: -1 }), "[]"], [bueno, null], [bueno, "{}"], [bueno, "\"abierto\""],
      ])
        await rejectsHint(() => servicioDentro("SELECT pagos_anotar_comparacion($1, $2, $3)", [orden, pago, contracargos]), "PT422", "evento_invalido");
      assert.equal(await seComparo(orden), false);
      await rejectsHint(() => anotar(randomUUID()), "PT404", "orden_no_disponible");
      // Sin decir las disputas, es que no tiene.
      assert.equal(await servicioDentro("SELECT pagos_anotar_comparacion($1, $2)", [orden, bueno]), null);
      assert.equal(await seComparo(orden), true);
    });
  });

  await test("se puede repetir, no se aplica sobre otro cuerpo y su reversa deja lo de antes", async () => {
    const FUNCIONES = ["pagos_revisar_latido()", "pagos_avisar_de_alerta()", "pagos_por_comparar()", "pagos_tomar_comparaciones(integer)",
      "pagos_anotar_comparacion(uuid, jsonb, jsonb)"];
    /** Sin la función no hay huella. */
    const huellas = (): Promise<(string | undefined)[]> => Promise.all(FUNCIONES.map((funcion) =>
      scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure($1)", [`public.${funcion}`])));
    const columnas = () => scalar(`SELECT count(*)::int FROM information_schema.columns
      WHERE table_name = 'ordenes_pago' AND column_name IN ('comparada_at', 'comparacion_tomada_at')`);
    await sinRastro(async () => {
      // 20261231007500 cambia cuatro de estas funciones: se quita antes, o el freno no reconoce los cuerpos.
      await quitarLoDeDespues(MIGRACION);
      const orden = await cobradaHace(48);
      await tomar(1);
      await anotar(orden);
      const puestas = await huellas();
      await db.exec(texto);
      assert.deepEqual([await huellas(), await columnas(), await seComparo(orden)], [puestas, 2, true]);

      await db.exec(await reversa(nombreReversa(MIGRACION)));
      const quedan = await huellas();
      assert.deepEqual([quedan.slice(2), await columnas()], [[undefined, undefined, undefined], 0]);
      // Los dos cuerpos que cambió vuelven a ser los de sus migraciones.
      for (const [i, de] of ["20261217090600_pagos_cron.sql", "20261231000500_pagos_fotos_y_alertas.sql"].entries()) {
        const nombre = FUNCIONES[i]!.replace("()", "");
        const [, cuerpo] = (await migration(de)).match(new RegExp(`FUNCTION public\\.${nombre}\\(\\)[^]*?AS \\$\\$([^]*?)\\$\\$;`)) ?? [];
        assert.equal(quedan[i], await scalar("SELECT md5(replace($1, chr(13), ''))", [cuerpo]), nombre);
      }

      await db.exec(texto);
      assert.deepEqual([await huellas(), await columnas()], [puestas, 2]);
    });
    for (const funcion of ["pagos_revisar_latido() RETURNS void", "pagos_por_comparar() RETURNS TABLE (orden_id uuid, desde timestamptz)"])
      await sinRastro(async () => {
        await quitarLoDeDespues(MIGRACION);
        await db.exec(`CREATE OR REPLACE FUNCTION public.${funcion} LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN NULL; END $$`);
        await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.pagos_\w+\(\) no es el revisado/);
      });
    // Con los acentos mal leídos tampoco: el cuerpo que quedaría no es el revisado.
    await sinRastro(async () => {
      await quitarLoDeDespues(MIGRACION);
      const malLeido = texto.replaceAll("é", Buffer.from("é", "utf8").toString("latin1"));
      await assert.rejects(() => db.exec(malLeido), /pagos: public\.pagos_\w+\(.*\) no quedo como debe/);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
