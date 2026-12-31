/** Las devoluciones de los pagos (20261231003000), en PGlite: sin red, cuentas ni llaves reales.
 *
 * El banco rechaza después una devolución y la orden vuelve a revisión, con una sola alerta; el dinero que ya regresó con
 * una disputa no se vuelve a pedir; y cada devolución deja anotado el monto que de verdad salió. Corre sobre las
 * migraciones reales (scripts/pagos-sql/base.ts), con el trabajador de verdad y el procesador simulado.
 *
 *   pnpm exec tsx scripts/test-pagos-devoluciones-sql.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { datosDeAlerta, textoDeAlerta } from "../apps/web/lib/pagos/alertas";
import { crearProveedorFalso, type ProveedorFalso } from "../supabase/functions/_shared/pagos/proveedor-falso.ts";
import {
  A, B, D, actorDentro, chat, cuentaPiloto, cuentaPruebas, db, migracionesPagos, migration, montarBase, nombreReversa,
  nuevaVenta, ordenDentro, rejects, rejectsHint, reversa, rolDentro, scalar, servicioDentro, sinRastro, test,
} from "./pagos-sql/base";
import { pasadaDelTrabajador } from "./pagos-sql/t04-servicio";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231003000_pagos_devoluciones.sql";
const CUENTA = "acct_falso_B";
/** Lo que cuesta la venta de las pruebas, en centavos. */
const MONTO = 15_000;

type Fila = Record<string, unknown>;
type Compra = { orden: string; pago: string };
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];

/** Una compra de A a B, en su chat, ya cobrada en los dos lados. */
async function compra(proveedor: ProveedorFalso, estado = "cobrada"): Promise<Compra> {
  const orden = await ordenDentro(await nuevaVenta({ chat }), estado);
  const pago: string = await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id = $1", [orden]);
  proveedor.fijarPago(pago, { estado: "capturado", capturado: MONTO, tresDS: "authenticated" });
  return { orden, pago };
}
const pedir = (orden: string, monto = MONTO): Promise<string> => scalar(
  "INSERT INTO pagos_operaciones (orden_id, tipo, monto) VALUES ($1, 'reembolsar', $2) RETURNING id", [orden, monto]);
/** VICINO devuelve ese monto y el trabajador lo hace. */
async function devolver(proveedor: ProveedorFalso, orden: string, monto = MONTO): Promise<void> {
  await pedir(orden, monto);
  assert.equal((await pasadaDelTrabajador(proveedor)).datos.operaciones, 1);
}
const enBuzon = (tipo: string, objeto: string): Promise<string> => servicioDentro(
  "SELECT pagos_registrar_evento('falso', $1, $2, $3, $4, NULL, false)", [`evt_${randomUUID()}`, tipo, CUENTA, objeto]);
/** Llega el aviso de que el banco rechazó una devolución, y el trabajador lo procesa. */
async function avisoDeRechazo(proveedor: ProveedorFalso, { pago }: Compra, reembolsado: number) {
  proveedor.fijarPago(pago, { reembolsado });
  await db.query("UPDATE pagos_eventos SET siguiente_intento_at = now() WHERE id = $1", [await enBuzon("reembolso.fallido", pago)]);
  const pasada = await pasadaDelTrabajador(proveedor);
  assert.equal(pasada.datos.eventos, 1);
  return pasada;
}
const aplicar = async (tipo: string, { orden, pago }: Compra, extra: Fila = {}): Promise<Fila> => servicioDentro(
  "SELECT aplicar_evento_pago($1::jsonb)", [JSON.stringify({ tipo, proveedor: "falso", cuentaExternaId: CUENTA, pagoExternoId: pago,
    pago: null, contracargo: null, cuenta: null, orden, ...extra })]);
const leido = (reembolsado: number): Fila => ({ pago: { estado: "capturado", capturable: 0, capturado: MONTO, reembolsado,
  tresDS: "authenticated", captureBefore: null, porVencimiento: false } });
/** El banco decide una disputa por ese monto. */
const disputa = (c: Compra, estado: "abierto" | "ganado" | "perdido", monto: number, id = `dp_${c.orden}`): Promise<Fila> =>
  aplicar(estado === "abierto" ? "contracargo.abierto" : "contracargo.cerrado", c,
    { contracargo: { id, monto, motivo: "fraudulent", estado, fechaLimite: null } });

const comoEsta = async (orden: string): Promise<unknown[]> => Object.values(
  (await filas("SELECT estado, monto_reembolsado FROM ordenes_pago WHERE id = $1", [orden]))[0] ?? {});
const alertasDe = (orden: string, tipo = "reembolso_fallido"): Promise<Fila[]> => filas(
  "SELECT detalle, atendida_at IS NOT NULL AS atendida FROM pagos_alertas WHERE orden_id = $1 AND tipo = $2 ORDER BY creada_at", [orden, tipo]);
const devoluciones = (orden: string): Promise<Fila[]> => filas(`SELECT estado, monto, respuesta ->> 'monto_pedido' AS pedido,
    respuesta ->> 'codigo' AS codigo FROM pagos_operaciones WHERE orden_id = $1 AND tipo = 'reembolsar' ORDER BY creada_at, monto DESC`, [orden]);
const pasos = (orden: string): Promise<Fila[]> =>
  filas("SELECT de, a, evento, datos FROM ordenes_historial WHERE orden_id = $1 ORDER BY id", [orden]);
/** Cuántas veces se le avisa en el chat y en la campana, y cuántas le suena al admin. */
const avisos = (orden: string, aviso: string): Promise<number> => scalar(`SELECT (
    (SELECT count(*) FROM messages m JOIN ordenes_pago o ON o.sale_confirmation_id = m.sale_confirmation_id
      WHERE o.id = $1::uuid AND m.message_type = $2)
    + (SELECT count(*) FROM notifications WHERE tipo = 'aviso_de_pago' AND data ->> 'orden_id' = $1::text AND data ->> 'aviso' = $2))::int`, [orden, aviso]);
const suenaAlAdmin = (titulo: string): Promise<number> =>
  scalar("SELECT count(*)::int FROM notifications WHERE user_id = $1 AND titulo = $2", [D, titulo]);
const pedidosAlProcesador = (proveedor: ProveedorFalso): number => proveedor.llamadas.filter(({ metodo }) => metodo === "reembolsar").length;
const resolver = (orden: string, resultado: string): Promise<Fila> =>
  servicioDentro("SELECT pagos_resolver_disputa($1, $2, $3, 'revisado en la prueba')", [D, orden, resultado]);

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();

  await test("el banco rechaza una devolución que ya estaba hecha: la orden vuelve a revisión y se sabe una sola vez", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await devolver(proveedor, c.orden);
      assert.deepEqual([await comoEsta(c.orden), await alertasDe(c.orden)], [["reembolsada", MONTO], []]);

      const { avisos: aSentry } = await avisoDeRechazo(proveedor, c, 0);
      assert.deepEqual(await comoEsta(c.orden), ["en_disputa", 0]);
      assert.equal(await scalar("SELECT cerrada_at IS NULL FROM ordenes_pago WHERE id = $1", [c.orden]), true);
      assert.deepEqual((await pasos(c.orden)).at(-1),
        { de: "reembolsada", a: "en_disputa", evento: "reembolso.fallido", datos: { monto: MONTO } });
      assert.deepEqual(await alertasDe(c.orden), [{ detalle: { evento: "reembolso_fallido" }, atendida: false }]);
      assert.deepEqual(aSentry.map(([alerta, ids]) => [alerta, ids.orden_id]), [["reembolso_fallido", c.orden]]);
      // Se enteran quien compra y quien vende (uno por el chat y otro por la campana), y el admin.
      assert.equal(await avisos(c.orden, "pago_en_revision"), 2);
      const { titulo } = textoDeAlerta("reembolso_fallido");
      assert.equal(await suenaAlAdmin(titulo), 1);
      assert.deepEqual(datosDeAlerta({ evento: "reembolso_fallido" }), ["Cómo se supo: el banco rechazó la devolución después de pedirla"]);
      // No es un movimiento por fuera: quien vende no hizo nada, y su cuenta sigue.
      assert.equal(await scalar("SELECT estado FROM pagos_cuentas_vendedor WHERE user_id = $1", [B]), "activa");
      assert.deepEqual(await alertasDe(c.orden, "fuera_de_banda"), []);

      // Releer el pago, y otro aviso igual, no cambian ni repiten nada.
      assert.equal((await aplicar("pago.sincronizado", c, leido(0))).motivo, "repetido");
      await avisoDeRechazo(proveedor, c, 0);
      assert.deepEqual([await comoEsta(c.orden), (await alertasDe(c.orden)).length], [["en_disputa", 0], 1]);
      assert.deepEqual([await avisos(c.orden, "pago_en_revision"), await suenaAlAdmin(titulo)], [2, 1]);
    });
  });

  await test("ya en revisión, el admin la resuelve: devuelve otra vez, o la cierra si el dinero regresó de otra forma", async () => {
    for (const [resultado, queda] of [["reembolso_total", ["reembolsada", MONTO]], ["sin_efecto", ["cobrada", 0]]] as const)
      await sinRastro(async () => {
        const proveedor = crearProveedorFalso();
        const c = await compra(proveedor);
        await devolver(proveedor, c.orden);
        await avisoDeRechazo(proveedor, c, 0);
        await resolver(c.orden, resultado);
        await pasadaDelTrabajador(proveedor);
        assert.deepEqual(await comoEsta(c.orden), queda, resultado);
        assert.deepEqual((await alertasDe(c.orden)).map(({ atendida }) => atendida), [true], resultado);
        assert.equal(pedidosAlProcesador(proveedor), resultado === "reembolso_total" ? 2 : 1);
      });
  });

  await test("solo baja lo que el banco rechazó: lo demás devuelto y lo perdido en una disputa se quedan", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      // De dos devoluciones parciales falla una. La orden seguía cobrada.
      const dos = await compra(proveedor);
      await devolver(proveedor, dos.orden, 4_000);
      await devolver(proveedor, dos.orden, 5_000);
      assert.deepEqual(await comoEsta(dos.orden), ["cobrada", 9_000]);
      await avisoDeRechazo(proveedor, dos, 4_000);
      assert.deepEqual(await comoEsta(dos.orden), ["en_disputa", 4_000]);
      assert.deepEqual((await pasos(dos.orden)).at(-1)?.datos, { monto: 5_000 });
    });
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await disputa(c, "perdido", 3_000);
      await devolver(proveedor, c.orden, 12_000);
      assert.deepEqual(await comoEsta(c.orden), ["reembolsada", MONTO]);
      await avisoDeRechazo(proveedor, c, 0);
      assert.deepEqual(await comoEsta(c.orden), ["en_disputa", 3_000]);
    });
    // Si una disputa ya regresó todo, el rechazo no deja nada que decidir: ni cambia la orden ni avisa.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await devolver(proveedor, c.orden);
      await disputa(c, "perdido", MONTO);
      await avisoDeRechazo(proveedor, c, 0);
      assert.deepEqual([await comoEsta(c.orden), await alertasDe(c.orden)], [["reembolsada", MONTO], []]);
    });
    // Con un caso ya abierto no cambia de estado, pero queda en su historia y se avisa.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await devolver(proveedor, c.orden, 5_000);
      await disputa(c, "abierto", 10_000);
      await avisoDeRechazo(proveedor, c, 0);
      assert.deepEqual(await comoEsta(c.orden), ["en_disputa", 0]);
      assert.deepEqual((await pasos(c.orden)).at(-1), { de: null, a: null, evento: "reembolso.fallido", datos: { monto: 5_000 } });
      assert.equal((await alertasDe(c.orden)).length, 1);
    });
  });

  await test("si la devolución todavía no estaba anotada, igual se avisa; una lectura suelta nunca baja lo devuelto", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await pedir(c.orden);
      const r = await aplicar("reembolso.fallido", c, leido(0));
      assert.deepEqual([r.aplicado, r.estado, r.alerta], [true, "cobrada", "reembolso_fallido"]);
      assert.equal((await devoluciones(c.orden))[0]?.estado, "pendiente");
    });
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await devolver(proveedor, c.orden);
      for (const tipo of ["pago.sincronizado", "reembolso.creado", "pago.capturado"]) {
        assert.equal((await aplicar(tipo, c, leido(0))).motivo, "repetido", tipo);
        assert.deepEqual([await comoEsta(c.orden), await alertasDe(c.orden)], [["reembolsada", MONTO], []], tipo);
      }
    });
  });

  await test("solo el servidor registra y aplica el aviso, y un tipo que no existe no entra", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await devolver(proveedor, c.orden);
      const registrar = `SELECT pagos_registrar_evento('falso', 'evt_x', 'reembolso.fallido', '${CUENTA}', '${c.pago}', NULL, false)`;
      const aplicarlo = `SELECT aplicar_evento_pago('${JSON.stringify({ tipo: "reembolso.fallido", proveedor: "falso",
        cuentaExternaId: CUENTA, pagoExternoId: c.pago, ...leido(0) })}'::jsonb)`;
      for (const llamada of [registrar, aplicarlo]) {
        for (const quien of [A, B, D]) await rejects(() => actorDentro(quien, llamada), "42501");
        await rejects(() => rolDentro("anon", { "request.jwt.claim.role": "anon" }, llamada), "42501");
        await rejectsHint(() => rolDentro("service_role", {}, llamada), "42501", "canal_de_servidor");
      }
      await rejectsHint(() => enBuzon("reembolso.otro", c.pago), "PT422", "evento_invalido");
      await rejectsHint(() => aplicar("reembolso.otro", c, leido(0)), "PT422", "evento_invalido");
      assert.deepEqual(await comoEsta(c.orden), ["reembolsada", MONTO]);
    });
  });

  await test("si la disputa ya regresó todo el dinero, la devolución que esperaba se cierra sin pedirla", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      const op = await pedir(c.orden);
      await disputa(c, "abierto", MONTO);
      assert.equal((await disputa(c, "perdido", MONTO)).estado, "reembolsada");
      assert.deepEqual(await devoluciones(c.orden), [{ estado: "ok", monto: 0, pedido: String(MONTO), codigo: "ya_devuelto" }]);
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.operaciones, 0);
      assert.equal(pedidosAlProcesador(proveedor), 0);
      // Ni la que iba a media petición: su resultado llega tarde y no abre nada.
      const tarde = await servicioDentro("SELECT registrar_resultado_operacion($1, 'rechazo', NULL, 'charge_disputed')", [op]);
      assert.deepEqual([tarde.estado_operacion, tarde.alerta, await alertasDe(c.orden)], ["ok", null, []]);
    });
    // También si se perdió antes de que VICINO anotara el cobro.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor, "captura_pendiente");
      await db.query("INSERT INTO pagos_operaciones (orden_id, tipo, monto) VALUES ($1, 'capturar', $2)", [c.orden, MONTO]);
      await pedir(c.orden);
      await disputa(c, "perdido", MONTO);
      assert.equal((await aplicar("pago.capturado", c, leido(0))).estado, "reembolsada");
      assert.deepEqual((await devoluciones(c.orden)).map(({ estado, monto }) => [estado, monto]), [["ok", 0]]);
    });
    // Si solo regresó una parte, lo que falta sí se pide.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await pedir(c.orden);
      await disputa(c, "perdido", 5_000);
      assert.equal((await devoluciones(c.orden))[0]?.estado, "pendiente");
      assert.equal((await pasadaDelTrabajador(proveedor)).datos.operaciones, 1);
      assert.deepEqual([await comoEsta(c.orden), proveedor.pago(c.pago)?.reembolsado], [["reembolsada", MONTO], 10_000]);
    });
  });

  await test("cada devolución deja el monto que de verdad salió, y el que se había pedido si fue otro", async () => {
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const entera = await compra(proveedor);
      await devolver(proveedor, entera.orden);
      assert.deepEqual(await devoluciones(entera.orden), [{ estado: "ok", monto: MONTO, pedido: null, codigo: null }]);
    });
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const parte = await compra(proveedor);
      await disputa(parte, "perdido", 5_000);
      await devolver(proveedor, parte.orden);
      assert.deepEqual(await devoluciones(parte.orden), [{ estado: "ok", monto: 10_000, pedido: String(MONTO), codigo: null }]);
    });
    // Se perdió una parte cuando la devolución entera ya había salido: salió entera.
    await sinRastro(async () => {
      const proveedor = crearProveedorFalso();
      const c = await compra(proveedor);
      await pedir(c.orden);
      await disputa(c, "perdido", 3_000);
      await aplicar("reembolso.creado", c, leido(MONTO));
      assert.deepEqual(await devoluciones(c.orden), [{ estado: "ok", monto: MONTO, pedido: null, codigo: null }]);
    });
  });

  await test("se puede repetir, no se aplica sobre otro cuerpo y su reversa deja lo de antes", async () => {
    const texto = await migration(MIGRACION);
    const FUNCIONES = ["pagos_transicion_valida(text, text)", "pagos_registrar_evento(text, text, text, text, text, text, boolean)",
      "pagos_reconciliar_pago(uuid, jsonb, text, uuid)", "aplicar_evento_pago(jsonb)"];
    const huellas = (): Promise<string[]> => Promise.all(FUNCIONES.map((funcion) =>
      scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure($1)", [`public.${funcion}`])));
    await sinRastro(async () => {
      const puestas = await huellas();
      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
      await db.exec(await reversa(nombreReversa(MIGRACION)));
      const quedan = await huellas();
      // Los cuatro cuerpos vuelven a ser los de sus migraciones.
      const DE = ["20261217090100_pagos_estados.sql", "20261217090300_pagos_rpc_servicio.sql",
        "20261222110000_pagos_eventos_una_vez.sql", "20261222110000_pagos_eventos_una_vez.sql"];
      for (const [i, funcion] of FUNCIONES.entries()) {
        const nombre = funcion.slice(0, funcion.indexOf("("));
        const [, cuerpo] = (await migration(DE[i]!)).match(new RegExp(`FUNCTION public\\.${nombre}\\([^]*?AS \\$\\$([^]*?)\\$\\$;`)) ?? [];
        assert.equal(quedan[i], await scalar("SELECT md5(replace($1, chr(13), ''))", [cuerpo]), nombre);
        assert.notEqual(quedan[i], puestas[i], nombre);
      }
      assert.equal(await scalar("SELECT pagos_transicion_valida('reembolsada', 'en_disputa')"), false);
      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
    });
    await sinRastro(async () => {
      await db.exec(`CREATE OR REPLACE FUNCTION public.pagos_transicion_valida(p_de text, p_a text) RETURNS boolean
        LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT true $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.pagos_transicion_valida\(text, text\) no es el revisado/);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
