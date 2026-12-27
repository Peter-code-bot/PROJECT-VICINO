/** La pausa general de los cobros (20261231000400), en PGlite: sin red, cuentas ni llaves reales.
 *
 * A quién detiene, que nada levante a nadie mientras dure, que lo que protege a las personas siga andando, quién vuelve
 * al quitarla y quién puede tocarla. Corre sobre las migraciones reales del chat, la venta y los pagos
 * (scripts/pagos-sql/base.ts).
 *
 *   pnpm exec tsx scripts/test-pagos-pausa-general-sql.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  A, B, C, D, actorDentro, cuentaPiloto, cuentaPruebas, db, en, fallaCon, fallaConHint, forzarOrden, hace, migracionesPagos,
  migration, montarBase, nombreReversa, nuevaVenta, ordenDentro, quitarLoDeDespues, rejects, rejectsHint, reversa,
  rolDentro, scalar, servicioDentro, sinRastro, test,
} from "./pagos-sql/base";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231000400_pagos_pausa_general.sql";
const NOTA = "el procesador no responde";
const PAUSADA = "suspendida por pausa_general";
const SE_QUEDO = "suspendida por pausa_con_alerta";

type Fila = Record<string, unknown>;
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];

const pausar = (admin: string | null = D, nota: string | null = NOTA): Promise<{ vendedores: number }> =>
  servicioDentro("SELECT pagos_pausar_todos($1, $2)", [admin, nota]);
const volver = (admin: string | null = D, nota: string | null = NOTA): Promise<{ vendedores: number; siguen: number }> =>
  servicioDentro("SELECT pagos_reanudar_todos($1, $2)", [admin, nota]);
const habilitar = (quien: string, si: boolean): Promise<unknown> =>
  servicioDentro("SELECT pagos_habilitar_vendedor_piloto($1, $2, $3, $4)", [D, quien, si, NOTA]);
const reactivar = (quien: string): Promise<unknown> =>
  servicioDentro("SELECT pagos_reactivar_cuenta($1, $2, $3)", [D, quien, NOTA]);
/** Lo que Stripe dice de una cuenta. */
const diceStripe = (quien: string, estado: string, puedeCobrar: boolean): Promise<unknown> =>
  servicioDentro("SELECT pagos_actualizar_cuenta('falso', $1, $2, $3)", [`acct_falso_${quien}`, estado, puedeCobrar]);

interface Cuenta { estado?: string; motivo?: string; vinculada?: boolean; puedeCobrar?: boolean; habilitado?: boolean }

/** Una persona que vende, con su cuenta de cobro: activa y habilitada si no se dice otra cosa. */
async function vendedor(c: Cuenta = {}): Promise<string> {
  const quien = randomUUID();
  await db.query("INSERT INTO profiles (id, nombre) VALUES ($1, 'Vendedor de prueba')", [quien]);
  await db.query(`INSERT INTO pagos_cuentas_vendedor
      (user_id, proveedor, cuenta_externa_id, estado, suspendida_motivo, puede_cobrar, habilitado_piloto)
    VALUES ($1, 'falso', $2, $3, $4, $5, $6)`, [quien, c.vinculada === false ? null : `acct_falso_${quien}`,
    c.estado ?? "activa", c.motivo ?? null, c.puedeCobrar ?? true, c.habilitado ?? true]);
  return quien;
}
const comoEsta = (quien: string): Promise<string> => scalar(`SELECT estado || coalesce(' por ' || suspendida_motivo, '')
  FROM pagos_cuentas_vendedor WHERE user_id = $1`, [quien]);
/** Una alerta abierta, de una cuenta o de una orden. */
const alerta = (de: { cuenta?: string; orden?: string }): Promise<string> => scalar(`INSERT INTO pagos_alertas (tipo, orden_id, cuenta_id)
  VALUES ('inconsistencia', $1, (SELECT id FROM pagos_cuentas_vendedor WHERE user_id = $2)) RETURNING id`, [de.orden ?? null, de.cuenta ?? null]);
const estadoDe = (orden: string): Promise<string> => scalar("SELECT estado FROM ordenes_pago WHERE id = $1", [orden]);

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();
  const texto = await migration(MIGRACION);

  await test("detiene a quien puede cobrar y a quien va a medio alta, y a nadie más", async () => {
    await sinRastro(async () => {
      const detenidos = [B, await vendedor(), await vendedor({ estado: "restringida", puedeCobrar: false }),
        await vendedor({ estado: "pendiente", vinculada: false, puedeCobrar: false }),
        // Ya no está habilitado, pero conserva su cuenta y puede tener entregas por cobrar.
        await vendedor({ habilitado: false })];
      const iguales = [
        [await vendedor({ estado: "suspendida", motivo: "codigos_fallidos" }), "suspendida por codigos_fallidos"],
        [await vendedor({ estado: "desconectada", puedeCobrar: false }), "desconectada"],
        [await vendedor({ estado: "pendiente", vinculada: false, puedeCobrar: false, habilitado: false }), "pendiente"],
      ] as const;
      const deBaja = await vendedor();
      await db.query("UPDATE pagos_cuentas_vendedor SET user_id = NULL WHERE user_id = $1", [deBaja]);

      assert.deepEqual(await pausar(), { vendedores: detenidos.length });
      for (const quien of detenidos) assert.equal(await comoEsta(quien), PAUSADA);
      for (const [quien, estado] of iguales) assert.equal(await comoEsta(quien), estado);
      assert.equal(await scalar("SELECT estado FROM pagos_cuentas_vendedor WHERE cuenta_externa_id = $1", [`acct_falso_${deBaja}`]), "activa");
    });
  });

  await test("mientras dure, nada levanta a nadie: ni Stripe, ni habilitarlo, ni reactivarlo, ni un cambio a mano", async () => {
    await sinRastro(async () => {
      const deAntes = await vendedor({ estado: "suspendida", motivo: "codigos_fallidos" });
      const desconectado = await vendedor({ estado: "desconectada" });
      await pausar();
      await diceStripe("B", "activa", true);
      await servicioDentro("SELECT aplicar_evento_pago($1::jsonb)", [JSON.stringify({ tipo: "cuenta.actualizada", proveedor: "falso",
        cuentaExternaId: "acct_falso_B", pagoExternoId: null, pago: null, contracargo: null, cuenta: { estado: "activa", puedeCobrar: true } })]);
      assert.equal(await comoEsta(B), PAUSADA);

      // A alguien nuevo, o a quien ya lo estaba.
      for (const quien of [C, B]) await rejectsHint(() => habilitar(quien, true), "PT409", "pausa_general");
      for (const quien of [B, deAntes]) await rejectsHint(() => reactivar(quien), "PT409", "pausa_general");
      for (const [quien, estado] of [[B, "activa"], [deAntes, "restringida"], [desconectado, "pendiente"]] as const)
        await fallaConHint("UPDATE pagos_cuentas_vendedor SET estado = $2 WHERE user_id = $1", [quien, estado], "PT409", "pausa_general");

      // Quitarle el permiso o soltar su cuenta de cobro sí se puede, y sigue detenido.
      await habilitar(B, false);
      await rejectsHint(() => habilitar(B, true), "PT409", "pausa_general");
      await fallaConHint("UPDATE pagos_cuentas_vendedor SET habilitado_piloto = true WHERE user_id = $1", [B], "PT409", "pausa_general");
      await servicioDentro("SELECT pagos_desvincular_cuenta($1, $2, $3)", [D, B, NOTA]);
      assert.equal(await comoEsta(B), PAUSADA);

      await volver();
      await habilitar(C, true);
      assert.equal(await comoEsta(C), "pendiente");
      await reactivar(deAntes);
      assert.equal(await comoEsta(deAntes), "activa");
    });
  });

  await test("quien quiere pagar o teclear un código lee que los cobros de ese vendedor están pausados", async () => {
    await sinRastro(async () => {
      const venta = await nuevaVenta();
      const porPagar = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      const apartada = await ordenDentro(await nuevaVenta(), "autorizada");
      const { codigo } = await actorDentro(A, "SELECT revelar_codigo_entrega($1)", [apartada]);
      const ofrece = () => actorDentro(A, "SELECT pagos_puede_ofrecer($1)", [venta]);
      const teclear = (cual: string) => actorDentro(B, "SELECT validar_codigo_entrega($1, $2)", [apartada, cual]);
      assert.equal(await ofrece(), true);

      await pausar();
      assert.equal(await ofrece(), false);
      for (const intento of [
        () => actorDentro(A, "SELECT crear_orden_protegida($1)", [venta]),
        () => servicioDentro("SELECT pagos_iniciar_reserva($1, $2)", [porPagar, A]),
        () => teclear(codigo), () => teclear(codigo === "000000" ? "111111" : "000000"),
      ]) await rejectsHint(intento, "PT409", "cobro_suspendido");
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_historial WHERE orden_id = $1 AND evento = 'codigo.fallido'",
        [apartada]), 0, "un código equivocado no le cuenta a quien está en pausa");

      // El código que ya tenía quien compra sirve al volver.
      await volver();
      assert.equal(await ofrece(), true);
      assert.equal((await teclear(codigo)).ok, true);
    });
  });

  await test("la función de entrega lee con su llave si es la pausa de todos; a quien vende la base no le dice por qué", async () => {
    await sinRastro(async () => {
      const motivo = "SELECT suspendida_motivo FROM pagos_cuentas_vendedor WHERE user_id = $1";
      const otra = await vendedor({ estado: "suspendida", motivo: "codigos_fallidos" });
      await pausar();
      assert.equal(await servicioDentro(motivo, [B]), "pausa_general");
      assert.equal(await servicioDentro(motivo, [otra]), "codigos_fallidos");
      await rejects(() => actorDentro(B, motivo, [B]), "42501");
    });
  });

  await test("a quien ya tenía abierto el formulario de la tarjeta el banco le aparta el monto, y no se le cobra mientras dure", async () => {
    await sinRastro(async () => {
      const orden = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_falso_abierto" });
      await pausar();
      await servicioDentro("SELECT aplicar_evento_pago($1::jsonb)", [JSON.stringify({
        tipo: "reserva.autorizada", proveedor: "falso", cuentaExternaId: "acct_falso_B", pagoExternoId: "pi_falso_abierto", contracargo: null, cuenta: null,
        pago: { estado: "requiere_captura", capturable: 15000, capturado: 0, reembolsado: 0, tresDS: "authenticated", captureBefore: en(7 * 24), porVencimiento: false },
      })]);
      assert.equal(await estadoDe(orden), "autorizada");
      const { codigo } = await actorDentro(A, "SELECT revelar_codigo_entrega($1)", [orden]);
      await rejectsHint(() => actorDentro(B, "SELECT validar_codigo_entrega($1, $2)", [orden, codigo]), "PT409", "cobro_suspendido");
      await actorDentro(A, "SELECT cancelar_orden($1, 'cambio_de_planes')", [orden]);
      assert.deepEqual(await filas("SELECT tipo FROM pagos_operaciones WHERE orden_id = $1", [orden]), [{ tipo: "anular" }]);
    });
  });

  await test("lo que protege a las personas sigue: cancelar, soltar lo vencido, reclamar y devolver", async () => {
    await sinRastro(async () => {
      const deA = await ordenDentro(await nuevaVenta(), "autorizada");
      const deB = await ordenDentro(await nuevaVenta(), "autorizada");
      const vencida = await ordenDentro(await nuevaVenta(), "autorizada", { entregar_antes_de: hace(1) });
      const cobrada = await ordenDentro(await nuevaVenta(), "cobrada");
      const tecleada = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      await db.query("INSERT INTO pagos_operaciones (orden_id, tipo, monto) VALUES ($1, 'capturar', 15000)", [tecleada]);
      const porHacer = (orden: string) => filas(`SELECT tipo FROM pagos_operaciones WHERE orden_id = $1 AND estado = 'pendiente'`, [orden]);
      await pausar();

      await actorDentro(A, "SELECT cancelar_orden($1, 'cambio_de_planes')", [deA]);
      await actorDentro(B, "SELECT cancelar_orden($1, 'no_se_presento')", [deB]);
      await servicioDentro("SELECT vencer_ordenes()");
      for (const orden of [deA, deB, vencida])
        assert.deepEqual([await estadoDe(orden), await porHacer(orden)], ["cancelada", [{ tipo: "anular" }]]);

      const reclamo = await actorDentro(A, "SELECT abrir_reclamo_orden($1, 'danado', 'llego con la pantalla rota', '{}')", [cobrada]);
      await actorDentro(B, "SELECT responder_reclamo_orden($1, 'la revisamos al entregar')", [reclamo]);
      await servicioDentro("SELECT resolver_reclamo_orden($1, $2, 'reembolso_total', $3, NULL)", [D, reclamo, NOTA]);
      assert.deepEqual(await porHacer(cobrada), [{ tipo: "reembolsar" }]);

      // Un código que se tecleó antes termina de cobrarse.
      await servicioDentro("SELECT aplicar_evento_pago($1::jsonb)", [JSON.stringify({
        tipo: "pago.capturado", proveedor: "falso", cuentaExternaId: "acct_falso_B", contracargo: null, cuenta: null,
        pagoExternoId: await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id = $1", [tecleada]),
        pago: { estado: "capturado", capturable: 0, capturado: 15000, reembolsado: 0, tresDS: "authenticated", captureBefore: null, porVencimiento: false },
      })]);
      assert.equal(await estadoDe(tecleada), "cobrada");
      assert.equal(await comoEsta(B), PAUSADA);
    });
  });

  await test("al volver regresa solo quien detuvo la pausa y no tiene una alerta abierta, como esté su cuenta en Stripe", async () => {
    await sinRastro(async () => {
      const activa = await vendedor();
      const restringida = await vendedor({ estado: "restringida", puedeCobrar: false });
      const aMedias = await vendedor({ estado: "pendiente", vinculada: false, puedeCobrar: false });
      const seCerro = await vendedor();
      const seAbrio = await vendedor({ estado: "restringida", puedeCobrar: false });
      const atendida = await vendedor();
      const deAntes = await vendedor({ estado: "suspendida", motivo: "codigos_fallidos" });
      const conAlerta = await vendedor();
      const porFuera = await vendedor();
      const seFue = await vendedor();
      await cuentaPiloto({ user: D }); // quien administra también vende
      const cuandoContar = () => filas("SELECT id, codigos_contados_desde FROM pagos_cuentas_vendedor ORDER BY id");
      const contaba = await cuandoContar();
      await pausar();

      // En la pausa pasan cosas.
      await diceStripe(seCerro, "restringida", false);
      await diceStripe(seAbrio, "activa", true);
      for (const cuenta of [conAlerta, D]) await alerta({ cuenta });
      await alerta({ orden: await ordenDentro(await nuevaVenta(), "cobrada") }); // vende B
      await alerta({ cuenta: atendida });
      const movida = await ordenDentro(await nuevaVenta(), "cobrada");
      await forzarOrden(movida, { seller_id: porFuera, cuenta_externa_id: `acct_falso_${porFuera}` });
      await db.query("SELECT pagos_fuera_de_banda($1, 'pago.reembolsado')", [movida]);
      assert.equal(await comoEsta(porFuera), "suspendida por fuera_de_banda");
      // Aun con su alerta ya atendida, lo que se movió por fuera se revisa aparte.
      await db.query(`UPDATE pagos_alertas SET atendida_at = now() WHERE orden_id = $1
        OR cuenta_id = (SELECT id FROM pagos_cuentas_vendedor WHERE user_id = $2)`, [movida, atendida]);
      await db.query("UPDATE pagos_cuentas_vendedor SET user_id = NULL WHERE user_id = $1", [seFue]);

      assert.deepEqual(await volver(), { vendedores: 6, siguen: 3 });
      for (const [quien, estado] of [
        [activa, "activa"], [restringida, "restringida"], [aMedias, "pendiente"], [seCerro, "restringida"], [seAbrio, "activa"],
        [atendida, "activa"], [deAntes, "suspendida por codigos_fallidos"], [porFuera, "suspendida por fuera_de_banda"],
        [conAlerta, SE_QUEDO], [B, SE_QUEDO], [D, SE_QUEDO],
      ] as const) assert.equal(await comoEsta(quien), estado);
      assert.deepEqual(await cuandoContar(), contaba, "los códigos equivocados de antes siguen contando");

      // Ya sin nada abierto, la siguiente pausa no los regresa: a ella le toca devolver solo a quien ella detuvo.
      await db.query("UPDATE pagos_alertas SET atendida_at = now() WHERE atendida_at IS NULL");
      await pausar();
      assert.deepEqual(await volver(), { vendedores: 6, siguen: 0 });
      for (const quien of [conAlerta, B, D]) assert.equal(await comoEsta(quien), SE_QUEDO);
      // Vuelven de uno en uno, y quien administra no puede con la suya.
      await reactivar(conAlerta);
      assert.equal(await comoEsta(conAlerta), "activa");
      await rejectsHint(() => reactivar(D), "42501", "admin_es_parte");
    });
  });

  await test("un movimiento por fuera no le cambia el motivo a quien ya estaba detenido por otra causa", async () => {
    await sinRastro(async () => {
      const deAntes = await vendedor({ estado: "suspendida", motivo: "codigos_fallidos" });
      const orden = await ordenDentro(await nuevaVenta(), "cobrada");
      await forzarOrden(orden, { seller_id: deAntes, cuenta_externa_id: `acct_falso_${deAntes}` });
      await db.query("SELECT pagos_fuera_de_banda($1, 'pago.reembolsado')", [orden]);
      assert.equal(await comoEsta(deAntes), "suspendida por codigos_fallidos");
    });
  });

  await test("repetir cualquiera de las dos no cambia nada", async () => {
    const todo = async () => JSON.stringify(await Promise.all(["pagos_cuentas_vendedor", "pagos_pausa_general", "audit_log"]
      .map((tabla) => filas(`SELECT to_jsonb(t) AS fila FROM ${tabla} t ORDER BY to_jsonb(t)::text`))));
    // Toda la prueba pasa en el mismo instante: con otra fecha se nota si algo se vuelve a escribir.
    const envejecer = () => db.exec(`UPDATE pagos_pausa_general SET desde = desde - interval '1 day';
      UPDATE pagos_cuentas_vendedor SET actualizada_at = now() - interval '1 day'`);
    await sinRastro(async () => {
      // Detenido con el motivo de la pausa, sin ninguna puesta: como queda si se revierte la migración a media pausa.
      await vendedor({ estado: "suspendida", motivo: "pausa_general" });
      await envejecer();
      const sinPausa = await todo();
      assert.deepEqual(await volver(), { vendedores: 0, siguen: 0 });
      assert.equal(await todo(), sinPausa);

      await pausar();
      await envejecer();
      const enPausa = await todo();
      assert.deepEqual(await pausar(), { vendedores: 0 });
      assert.equal(await todo(), enPausa);

      await volver();
      await envejecer();
      const deVuelta = await todo();
      assert.deepEqual(await volver(), { vendedores: 0, siguen: 0 });
      assert.equal(await todo(), deVuelta);
    });
  });

  await test("cada cambio deja un renglón en la bitácora: quién, a cuántos y por qué", async () => {
    await sinRastro(async () => {
      await vendedor();
      await alerta({ cuenta: B });
      await pausar(D, `  ${NOTA} `);
      await volver();
      const renglon = (accion: string, metadata: Fila) =>
        ({ actor_id: D, action: `pagos.${accion}`, target_type: "pagos_pausa", target_id: null, metadata });
      const bitacora = () => filas(`SELECT actor_id, action, target_type, target_id, metadata FROM audit_log
        WHERE target_type = 'pagos_pausa' ORDER BY action, metadata ->> 'vendedores' DESC`);
      assert.deepEqual(await bitacora(), [
        renglon("pagos_pausar_todos", { vendedores: 2, nota: NOTA }),
        renglon("pagos_reanudar_todos", { vendedores: 1, siguen: 1, nota: NOTA }),
      ]);
      // Sin nadie a quien detener, la pausa cuenta igual: a nadie se le habilita.
      await db.query("UPDATE pagos_cuentas_vendedor SET estado = 'desconectada'");
      assert.deepEqual(await pausar(), { vendedores: 0 });
      assert.deepEqual((await bitacora()).slice(0, 2).map(({ metadata }) => metadata),
        [{ vendedores: 2, nota: NOTA }, { vendedores: 0, nota: NOTA }]);
      await rejectsHint(() => habilitar(C, true), "PT409", "pausa_general");
    });
  });

  await test("solo una persona administradora, por el canal del servidor y con su nota", async () => {
    await sinRastro(async () => {
      await db.query("INSERT INTO user_roles VALUES ($1, 'moderator')", [C]);
      for (const funcion of ["pagos_pausar_todos", "pagos_reanudar_todos"]) {
        const llamar = `SELECT ${funcion}($1, $2)`;
        for (const rol of ["anon", "authenticated"] as const)
          await rejects(() => rolDentro(rol, { "request.jwt.claim.sub": D, "request.jwt.claim.role": rol }, llamar, [D, NOTA]), "42501");
        await fallaConHint(llamar, [D, NOTA], "42501", "canal_de_servidor");
        for (const quien of [A, C, randomUUID(), null])
          await rejectsHint(() => servicioDentro(llamar, [quien, NOTA]), "42501", "no_es_admin");
        for (const nota of [null, "corta", " ".repeat(20), "x".repeat(1001)])
          await rejectsHint(() => servicioDentro(llamar, [D, nota]), "PT422", "nota_requerida");
      }
      assert.equal(await comoEsta(B), "activa");
      await habilitar(C, true); // no quedó ninguna pausa a medias

      await pausar();
      const leer = "SELECT desde IS NOT NULL FROM pagos_pausa_general";
      assert.equal(await servicioDentro(leer), true);
      for (const rol of ["anon", "authenticated"] as const)
        await rejects(() => rolDentro(rol, { "request.jwt.claim.sub": D, "request.jwt.claim.role": rol }, leer), "42501");
      await rejects(() => servicioDentro("UPDATE pagos_pausa_general SET desde = NULL RETURNING 1"), "42501");
      await rejects(() => servicioDentro("INSERT INTO pagos_pausa_general DEFAULT VALUES RETURNING 1"), "42501");
      // Una sola fila: no puede haber dos pausas que se contradigan.
      await fallaCon("INSERT INTO pagos_pausa_general (unica) VALUES (false)", [], "23514");
      await fallaCon("INSERT INTO pagos_pausa_general DEFAULT VALUES", [], "23505");
    });
  });

  await test("la pausa y las altas usan la misma llave, y las altas no la esperan", async () => {
    const cuerpo = (funcion: string): Promise<string> => scalar("SELECT prosrc FROM pg_proc WHERE oid = $1::regprocedure", [funcion]);
    const llave = "pg_catalog.hashtextextended('pagos:pausa', 0)";
    for (const funcion of ["public.pagos_pausar_todos(uuid, text)", "public.pagos_reanudar_todos(uuid, text)"])
      assert.ok((await cuerpo(funcion)).includes(`pg_catalog.pg_advisory_xact_lock(${llave})`), funcion);
    assert.ok((await cuerpo("public.pagos_guardia_pausa()")).includes(`pg_catalog.pg_try_advisory_xact_lock_shared(${llave})`));
  });

  await test("se puede repetir con la pausa puesta, no se aplica sobre otro cuerpo y su reversa no reactiva a nadie", async () => {
    /** Sin la función no hay huella. */
    const huellas = () => Promise.all(["public.pagos_fuera_de_banda(uuid, text)", "public.pagos_guardia_pausa()",
      "public.pagos_pausar_todos(uuid, text)", "public.pagos_reanudar_todos(uuid, text)"].map((funcion): Promise<string | undefined> =>
      scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure($1)", [funcion])));
    await sinRastro(async () => {
      await pausar();
      const puestas = await huellas();
      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
      assert.equal(await scalar("SELECT desde IS NOT NULL FROM pagos_pausa_general"), true);
      assert.equal(await comoEsta(B), PAUSADA);

      await quitarLoDeDespues(MIGRACION);
      await db.exec(await reversa(nombreReversa(MIGRACION)));
      const [fueraDeBanda, ...nuevas] = await huellas();
      assert.deepEqual(nuevas, [undefined, undefined, undefined]);
      assert.notEqual(fueraDeBanda, puestas[0]);
      assert.equal(await scalar("SELECT to_regclass('public.pagos_pausa_general') IS NULL"), true);
      assert.equal(await comoEsta(B), PAUSADA);
      await reactivar(B);
      assert.equal(await comoEsta(B), "activa");

      // Se vuelve a aplicar: la reversa dejó el cuerpo de antes, el único que acepta además del suyo.
      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
      await db.exec(`CREATE OR REPLACE FUNCTION public.pagos_fuera_de_banda(p_orden_id uuid, p_evento text) RETURNS void
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN NULL; END $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.pagos_fuera_de_banda\(uuid, text\) no es el revisado/);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
