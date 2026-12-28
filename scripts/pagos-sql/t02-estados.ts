/** T-02 (maquina de estados, avisos y guardia de la venta protegida): las pruebas "estados: ...".
 * Las internas se llaman como dueno, dentro de sinRastro; la guardia, como cliente. */
import assert from "node:assert/strict";
import {
  A, B, C, D, E, asActor, asAnon, asService, bloque, chat, chatEntre, db, fallaCon, fallaConHint, fallarAlInsertar, migration,
  nuevaVenta, ordenDentro, ordenFijada, pf, rejects, rejectsHint, retirar, reversa, scalar, sinRastro, test,
} from "./base";

/** La migracion de T-02. */
export const ESTADOS_MIGRACION = "20261217090100_pagos_estados.sql";

const ESTADOS = ["pendiente_pago","autorizada","captura_pendiente","captura_fallida","cobrada",
  "en_disputa","cancelada","expirada","reembolsada"];
const VALIDAS = new Set(["pendiente_pago>autorizada","pendiente_pago>expirada","pendiente_pago>cancelada",
  "autorizada>captura_pendiente","autorizada>cancelada","autorizada>en_disputa","captura_pendiente>cobrada",
  "captura_pendiente>captura_fallida","captura_fallida>captura_pendiente","captura_fallida>cancelada",
  "captura_fallida>en_disputa","cobrada>en_disputa","cobrada>reembolsada","en_disputa>cobrada",
  "en_disputa>captura_pendiente","en_disputa>cancelada","en_disputa>reembolsada",
  // Desde 20261231003000: el banco rechazo la devolucion y la orden vuelve a revision.
  "reembolsada>en_disputa"]);

/** Las internas de T-02: nadie del cliente ni el canal de servicio las ejecuta. */
export const INTERNAS_T02 = [
  "pagos_transicion_valida(text,text)",
  "pagos_cambiar_estado(uuid,text,text,text,uuid,jsonb)",
  "pagos_hmac_codigo(uuid,text,text)",
  "pagos_alertar(text,uuid,uuid,jsonb)",
  "pagos_aviso_chat(uuid,text)",
  "pagos_avisar_a(uuid,text,text,text,jsonb,text)",
  "pagos_avisar_de_disputa()",
  "pagos_venta_con_orden_viva(uuid)",
  "pagos_guardia_venta_protegida()",
];

const cambiar = "SELECT (pagos_cambiar_estado($1,$2,$3,$4,$5)).estado";
const puntos = "SELECT trust_points FROM profiles WHERE id=$1";

/** Los no leidos del chat de A (a, comprador) y B (b, vendedor). */
async function noLeidos(): Promise<{ a: number; b: number }> {
  return (await db.query("SELECT no_leidos_comprador AS a, no_leidos_vendedor AS b FROM chats WHERE id=$1",
    [chat])).rows[0] as { a: number; b: number };
}

export async function pruebasEstados(): Promise<void> {
  await test("estados: 18 transiciones validas de 81", async () => {
    let validas = 0;
    for (const de of ESTADOS) for (const a of ESTADOS) {
      const r = await scalar("SELECT pagos_transicion_valida($1,$2)", [de, a]);
      assert.equal(r, VALIDAS.has(`${de}>${a}`), `${de} -> ${a}`);
      if (r) validas++;
    }
    assert.equal(validas, 18);
    assert.equal(await scalar("SELECT pagos_transicion_valida('autorizada', NULL)"), false);
    assert.equal(await scalar("SELECT pagos_transicion_valida('pagada', 'cobrada')"), false);
    // Internas: ni el cliente ni el canal de servicio las llaman.
    for (const f of INTERNAS_T02) for (const rol of ["anon", "authenticated", "service_role"])
      assert.equal(await scalar("SELECT has_function_privilege($1, $2, 'EXECUTE')", [rol, `public.${f}`]), false,
        `${rol} ejecuta ${f}`);
    // HMAC: la llave de Vault por defecto, distinto por orden y por codigo.
    const [o1, o2] = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2"];
    const h = await scalar("SELECT pagos_hmac_codigo($1,'482913')", [o1]);
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(await scalar(`SELECT pagos_hmac_codigo($1,'482913',
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='pagos_codigo_llave'))`, [o1]), h);
    assert.equal(await scalar(`SELECT encode(extensions.hmac($1::text || ':482913',
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='pagos_codigo_llave'), 'sha256'), 'hex')`, [o1]), h);
    assert.notEqual(await scalar("SELECT pagos_hmac_codigo($1,'482913')", [o2]), h);
    assert.notEqual(await scalar("SELECT pagos_hmac_codigo($1,'482914')", [o1]), h);
    await rejects(() => asActor(A, "SELECT pagos_transicion_valida('autorizada','cancelada')"), "42501");
    await rejects(() => asService("SELECT pagos_alertar('inconsistencia')"), "42501");
    await rejects(() => asAnon("SELECT pagos_venta_con_orden_viva(gen_random_uuid())"), "42501");
  });

  await test("estados: cambiar exige el estado esperado y anota", async () => {
    await sinRastro(async () => {
      const o = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      await fallaConHint(cambiar, [o, "autorizada", "captura_pendiente", "x", null], "PT409", "estado_no_permite");
      await fallaConHint(cambiar, [o, "pendiente_pago", "cobrada", "x", null], "PT409", "estado_no_permite");
      await fallaConHint(cambiar, [o, "pendiente_pago", "pendiente_pago", "x", null], "PT409", "estado_no_permite");
      await fallaConHint(cambiar, ["00000000-0000-4000-8000-0000000000ff", "pendiente_pago", "autorizada", "x", null],
        "PT404", "orden_no_disponible");
      assert.equal(await scalar(cambiar, [o, "pendiente_pago", "autorizada", "reserva.autorizada", null]), "autorizada");
      const h = (await db.query("SELECT de, a, evento, actor_id, datos FROM ordenes_historial WHERE orden_id=$1", [o])).rows;
      assert.deepEqual(h, [{ de: "pendiente_pago", a: "autorizada", evento: "reserva.autorizada", actor_id: null, datos: {} }]);
      assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]), "autorizada");
      // Con actor y datos, y la orden se devuelve entera.
      assert.equal(await scalar(`SELECT (pagos_cambiar_estado($1,'autorizada','en_disputa','reclamo.abierto',$2,
        '{"reclamo":"r1"}')).cerrada_at IS NULL`, [o, A]), true);
      assert.deepEqual((await db.query(`SELECT actor_id, datos FROM ordenes_historial WHERE orden_id=$1 ORDER BY id DESC
        LIMIT 1`, [o])).rows[0], { actor_id: A, datos: { reclamo: "r1" } });
      // en_disputa -> cobrada solo con algo capturado.
      await fallaConHint(cambiar, [o, "en_disputa", "cobrada", "x", null], "PT409", "estado_no_permite");
      // Fuera de la funcion, la bandera de la venta queda apagada.
      assert.notEqual(await scalar("SELECT current_setting('vicino.pagos_sistema', true)"), "on");
    });
  });

  await test("estados: cobrada completa la venta con el disparador de siempre", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta();
      const o = await ordenDentro(v, "captura_pendiente", { monto_capturado: 15000 });
      const okAntes = await scalar("SELECT ventas_protegidas_ok FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]);
      const [pa, pb] = [await scalar(puntos, [A]), await scalar(puntos, [B])];
      assert.equal(await scalar(cambiar, [o, "captura_pendiente", "cobrada", "operacion.capturar", null]), "cobrada");
      const venta = (await db.query("SELECT status::text, buyer_confirmed, buyer_confirmed_at IS NOT NULL AS fecha FROM sale_confirmations WHERE id=$1", [v])).rows[0];
      assert.deepEqual(venta, { status: "completed", buyer_confirmed: true, fecha: true });
      assert.equal(await scalar(`SELECT reclamo_hasta = cobrada_at + interval '24 hours' AND cerrada_at IS NOT NULL
        FROM ordenes_pago WHERE id=$1`, [o]), true);
      assert.equal(await scalar("SELECT ventas_protegidas_ok FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]), okAntes + 1);
      assert.equal(await scalar(puntos, [A]), pa + 3);
      assert.equal(await scalar(puntos, [B]), pb + 10);
      // Volver a cobrada despues de una disputa no repite fechas, contador ni puntos.
      // now() no avanza dentro de la transaccion: se mueven las fechas al pasado para ver que no cambian.
      await db.query(`UPDATE ordenes_pago SET cobrada_at = now() - interval '3 hours',
        reclamo_hasta = now() + interval '21 hours' WHERE id=$1`, [o]);
      assert.equal(await scalar(cambiar, [o, "cobrada", "en_disputa", "reclamo.abierto", A]), "en_disputa");
      assert.equal(await scalar("SELECT cerrada_at FROM ordenes_pago WHERE id=$1", [o]), null);
      assert.equal(await scalar(cambiar, [o, "en_disputa", "cobrada", "reclamo.resuelto", null]), "cobrada");
      assert.equal(await scalar(`SELECT cobrada_at = now() - interval '3 hours'
        AND reclamo_hasta = now() + interval '21 hours' FROM ordenes_pago WHERE id=$1`, [o]), true);
      assert.equal(await scalar("SELECT cerrada_at IS NOT NULL FROM ordenes_pago WHERE id=$1", [o]), true);
      assert.equal(await scalar("SELECT ventas_protegidas_ok FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]), okAntes + 1);
      assert.equal(await scalar(puntos, [B]), pb + 10);
      // Comida: 2 h de reclamo.
      const f = await ordenDentro(await nuevaVenta({ producto: pf }), "captura_pendiente");
      await db.query(cambiar, [f, "captura_pendiente", "cobrada", "operacion.capturar", null]);
      assert.equal(await scalar("SELECT reclamo_hasta = cobrada_at + interval '2 hours' FROM ordenes_pago WHERE id=$1", [f]), true);
    });
  });

  await test("estados: cancelada y expirada cierran la venta sin restar puntos", async () => {
    await sinRastro(async () => {
      const [pa, pb] = [await scalar(puntos, [A]), await scalar(puntos, [B])];
      const v1 = await nuevaVenta();
      const o1 = await ordenDentro(v1, "autorizada");
      await db.query(cambiar, [o1, "autorizada", "cancelada", "orden.vencida", null]);
      assert.deepEqual((await db.query(`SELECT status::text, cancelled_by, cancel_reason, cancelled_at IS NOT NULL AS fecha
        FROM sale_confirmations WHERE id=$1`, [v1])).rows[0],
        { status: "cancelled", cancelled_by: null, cancel_reason: "pago_al_recibir", fecha: true });
      assert.equal(await scalar(puntos, [A]), pa);
      assert.equal(await scalar(puntos, [B]), pb);
      assert.equal(await scalar("SELECT cerrada_at IS NOT NULL FROM ordenes_pago WHERE id=$1", [o1]), true);
      const v2 = await nuevaVenta();
      const o2 = await ordenDentro(v2, "pendiente_pago");
      await db.query(cambiar, [o2, "pendiente_pago", "expirada", "orden.expirada", null]);
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [v2]), "expired");
      // Quien cancela, si es parte, queda como cancelled_by; un tercero no.
      const v3 = await nuevaVenta();
      const o3 = await ordenDentro(v3, "pendiente_pago");
      await db.query(cambiar, [o3, "pendiente_pago", "cancelada", "orden.cancelada", A]);
      assert.equal(await scalar("SELECT cancelled_by FROM sale_confirmations WHERE id=$1", [v3]), A);
      const v4 = await nuevaVenta();
      const o4 = await ordenDentro(v4, "pendiente_pago");
      await db.query(cambiar, [o4, "pendiente_pago", "cancelada", "orden.cancelada", C]);
      assert.equal(await scalar("SELECT cancelled_by FROM sale_confirmations WHERE id=$1", [v4]), null);
      // Una venta que ya no esta pendiente no cambia.
      const v5 = await nuevaVenta();
      const o5 = await ordenDentro(v5, "pendiente_pago");
      await db.query("SELECT set_config('vicino.pagos_sistema','on',true)");
      await db.query("UPDATE sale_confirmations SET status='expired' WHERE id=$1", [v5]);
      await db.query("SELECT set_config('vicino.pagos_sistema','off',true)");
      await db.query(cambiar, [o5, "pendiente_pago", "cancelada", "orden.cancelada", A]);
      assert.deepEqual((await db.query("SELECT status::text, cancelled_by FROM sale_confirmations WHERE id=$1", [v5])).rows[0],
        { status: "expired", cancelled_by: null });
    });
  });

  await test("estados: reembolso tras cobrar no toca la venta", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta();
      const o = await ordenDentro(v, "captura_pendiente", { monto_capturado: 15000 });
      await db.query(cambiar, [o, "captura_pendiente", "cobrada", "operacion.capturar", null]);
      const [pa, pb] = [await scalar(puntos, [A]), await scalar(puntos, [B])];
      await db.query(cambiar, [o, "cobrada", "en_disputa", "contracargo.abierto", null]);
      await db.query("UPDATE ordenes_pago SET monto_reembolsado = 15000 WHERE id=$1", [o]);
      await db.query(cambiar, [o, "en_disputa", "reembolsada", "operacion.reembolsar", null]);
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [v]), "completed");
      assert.equal(await scalar(puntos, [A]), pa);
      assert.equal(await scalar(puntos, [B]), pb);
      assert.equal(await scalar("SELECT estado || ':' || (cerrada_at IS NOT NULL) FROM ordenes_pago WHERE id=$1", [o]),
        "reembolsada:true");
      await fallaConHint(cambiar, [o, "reembolsada", "cobrada", "x", null], "PT409", "estado_no_permite");
    });
  });

  await test("estados: avisos uno por venta y tipo", async () => {
    await sinRastro(async () => {
      const avisos = `SELECT message_type, autor_id, texto FROM messages
        WHERE sale_confirmation_id=$1 AND message_type IN ('pago_apartado','pago_cobrado') ORDER BY created_at, message_type`;
      const v = await nuevaVenta({ chat });
      const o = await ordenDentro(v, "pendiente_pago");
      await db.query(cambiar, [o, "pendiente_pago", "autorizada", "reserva.autorizada", null]);
      let filas = (await db.query(avisos, [v])).rows as any[];
      assert.equal(filas.length, 1);
      assert.equal(filas[0].message_type, "pago_apartado");
      assert.equal(filas[0].autor_id, A);
      assert.equal(filas[0].texto, "Pago al recibir: el banco apartó el monto. Se cobra cuando el comprador da su código.");
      await db.query("SELECT pagos_aviso_chat($1,'pago_apartado')", [o]);
      assert.equal((await db.query(avisos, [v])).rows.length, 1);
      await db.query(cambiar, [o, "autorizada", "captura_pendiente", "codigo.verificado", B]);
      await db.query(cambiar, [o, "captura_pendiente", "cobrada", "operacion.capturar", null]);
      filas = (await db.query(avisos, [v])).rows as any[];
      assert.equal(filas.length, 2);
      const cobrado = filas.find((f) => f.message_type === "pago_cobrado");
      assert.equal(cobrado.autor_id, B);
      assert.equal(cobrado.texto, "Pago al recibir: cobrado.");
      // Un tipo que no conoce no frena a quien lo pide: no escribe nada y queda la alerta.
      await db.query("SELECT pagos_aviso_chat($1,'pago_otro')", [o]);
      assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE sale_confirmation_id=$1", [v]), 2);
      assert.deepEqual((await db.query("SELECT tipo, detalle FROM pagos_alertas WHERE orden_id=$1", [o])).rows,
        [{ tipo: "aviso_fallido", detalle: { aviso: "pago_otro", sqlstate: "PT422" } }]);
      // Sin chat: ni aviso ni error.
      const s = await nuevaVenta({ comprador: E });
      const os = await ordenDentro(s, "pendiente_pago");
      await db.query(cambiar, [os, "pendiente_pago", "autorizada", "reserva.autorizada", null]);
      assert.equal((await db.query(avisos, [s])).rows.length, 0);
      // Otra venta recibe el suyo aunque esta ya tenga los dos.
      const w = await nuevaVenta({ comprador: E, chat: await chatEntre(E, B) });
      await db.query(cambiar, [await ordenDentro(w, "pendiente_pago"), "pendiente_pago", "autorizada", "reserva.autorizada", null]);
      assert.equal((await db.query(avisos, [w])).rows.length, 1);
    });
  });

  await test("estados: un aviso que ya existe no suma otro no leido", async () => {
    await sinRastro(async () => {
      const antes = await noLeidos();
      const v = await nuevaVenta({ chat });
      const o = await ordenDentro(v, "captura_pendiente", { monto_capturado: 15000 });
      await db.query(cambiar, [o, "captura_pendiente", "cobrada", "operacion.capturar", null]);
      const cobrada = await noLeidos();
      assert.deepEqual(cobrada, { a: antes.a + 1, b: antes.b });
      await db.query("SELECT pagos_aviso_chat($1,'pago_cobrado')", [o]);
      assert.deepEqual(await noLeidos(), cobrada);
      // Un contracargo la saca de cobrada; ganado, vuelve: pago_cobrado no se repite y el vendedor se entera de los dos cambios.
      await db.query(cambiar, [o, "cobrada", "en_disputa", "contracargo.abierto", null]);
      await db.query(cambiar, [o, "en_disputa", "cobrada", "contracargo.ganado", null]);
      assert.deepEqual(await noLeidos(), { a: cobrada.a, b: cobrada.b + 2 });
      assert.equal(await scalar("SELECT string_agg(message_type, ',' ORDER BY message_type) FROM messages WHERE sale_confirmation_id=$1", [v]),
        "pago_cobrado,pago_contracargo,pago_contracargo_abierto");
    });
  });

  await test("estados: lo que pasa despues de apartar llega al chat de la otra persona", async () => {
    // En futuro: al escribir el aviso, la anulacion apenas se le va a pedir al banco.
    const LIBERA = " No se cobra nada; el banco liberará el monto (puede tardar unos días).";
    const COBRADO = { monto_capturado: 15000, cobrada_at: new Date().toISOString() };
    // De, a, evento, actor, autor del aviso (el no leido y el push son de la otra persona), texto y columnas de la orden.
    type Caso = readonly [string, string, string, string | null, string, string, Record<string, unknown>?];
    const CASOS: readonly Caso[] = [
      ["autorizada", "cancelada", "orden.cancelada", A, A, `el comprador lo canceló.${LIBERA}`],
      ["autorizada", "cancelada", "orden.cancelada", B, B, `el vendedor lo canceló.${LIBERA}`],
      ["autorizada", "cancelada", "entrega.vencida", null, A, `se acabó el plazo de entrega.${LIBERA}`],
      ["autorizada", "cancelada", "pago.vencido", null, A, `el pago se canceló.${LIBERA}`],
      ["captura_fallida", "cancelada", "orden.cancelada", D, A, `el pago se canceló.${LIBERA}`],
      ["autorizada", "en_disputa", "reclamo.abierto", A, A,
        "el comprador reportó un problema. El vendedor puede responder al reclamo en este chat."],
      ["cobrada", "en_disputa", "contracargo.abierto", null, A, "este pago está en revisión."],
      ["autorizada", "en_disputa", "pago.fuera_de_banda", null, B, "este pago está en revisión."],
      ["cobrada", "en_disputa", "reembolso.fuera_de_banda", null, B, "este pago está en revisión."],
      ["en_disputa", "cobrada", "reclamo.resuelto", D, B, "terminó la revisión. El pago queda cobrado.", COBRADO],
      ["en_disputa", "cobrada", "reembolso.confirmado", null, B,
        "terminó la revisión. El pago queda cobrado y se reembolsaron $50.00 en total.", { ...COBRADO, monto_reembolsado: 5000 }],
      ["en_disputa", "reembolsada", "reembolso.confirmado", null, B,
        "terminó la revisión. El dinero regresa al comprador.", { ...COBRADO, monto_reembolsado: 15000 }],
      ["en_disputa", "cancelada", "reclamo.resuelto", D, B, `terminó la revisión.${LIBERA}`],
      ["en_disputa", "cobrada", "contracargo.ganado", null, A, "terminó la revisión. El pago queda cobrado.", COBRADO],
      ["en_disputa", "reembolsada", "contracargo.perdido", null, A,
        "terminó la revisión. El dinero regresa al comprador.", { ...COBRADO, monto_reembolsado: 15000 }],
    ];
    for (const [de, a, evento, actor, autor, texto, columnas] of CASOS)
      await sinRastro(async () => {
        const caso = `${de} > ${a}, ${evento}`;
        const v = await nuevaVenta({ chat });
        const o = await ordenDentro(v, de, columnas);
        const antes = await noLeidos();
        await db.query(cambiar, [o, de, a, evento, actor]);
        assert.deepEqual((await db.query("SELECT autor_id, texto FROM messages WHERE sale_confirmation_id=$1", [v])).rows,
          [{ autor_id: autor, texto: `Pago al recibir: ${texto}` }], caso);
        assert.deepEqual(await noLeidos(), { a: antes.a + (autor === B ? 1 : 0), b: antes.b + (autor === A ? 1 : 0) }, caso);
      });
  });

  await test("estados: sin dinero apartado, o a media operacion, no hay aviso", async () => {
    const CALLADAS = [["pendiente_pago", "cancelada", "orden.cancelada", A], ["pendiente_pago", "expirada", "orden.expirada", null],
      ["autorizada", "captura_pendiente", "codigo.verificado", B], ["captura_pendiente", "captura_fallida", "captura.rechazada", null],
      ["captura_fallida", "captura_pendiente", "captura.reintentada", D], ["en_disputa", "captura_pendiente", "disputa.resuelta", D]] as const;
    for (const [de, a, evento, actor] of CALLADAS)
      await sinRastro(async () => {
        const v = await nuevaVenta({ chat });
        await db.query(cambiar, [await ordenDentro(v, de), de, a, evento, actor]);
        assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE sale_confirmation_id=$1", [v]), 0, `${de} > ${a}`);
      });
  });

  await test("estados: entre bloqueados el pago sigue, sin escribir en el chat", async () => {
    await sinRastro(async () => {
      for (const [quien, aQuien] of [[A, B], [B, A]]) {
        await db.query("INSERT INTO user_blocks VALUES ($1,$2)", [quien, aQuien]);
        const v = await nuevaVenta({ chat });
        const o = await ordenDentro(v, "pendiente_pago");
        await db.query(cambiar, [o, "pendiente_pago", "autorizada", "reserva.autorizada", null]);
        await db.query(cambiar, [o, "autorizada", "captura_pendiente", "codigo.verificado", B]);
        await db.query("UPDATE ordenes_pago SET monto_capturado = 15000 WHERE id=$1", [o]);
        await db.query(cambiar, [o, "captura_pendiente", "cobrada", "operacion.capturar", null]);
        assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [v]), "completed");
        const w = await nuevaVenta({ chat });
        const cancelada = await ordenDentro(w, "autorizada");
        await db.query(cambiar, [cancelada, "autorizada", "cancelada", "orden.cancelada", quien]);
        assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE sale_confirmation_id IN ($1,$2)", [v, w]), 0);
        assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE orden_id IN ($1,$2)", [o, cancelada]), 0, "no es un fallo");
        await db.query("DELETE FROM user_blocks");
      }
      // Un bloqueo con otra persona no cuenta.
      await db.query("INSERT INTO user_blocks VALUES ($1,$2),($2,$1),($2,$3),($3,$2)", [A, C, B]);
      const v = await nuevaVenta({ chat });
      await db.query(cambiar, [await ordenDentro(v, "pendiente_pago"), "pendiente_pago", "autorizada", "reserva.autorizada", null]);
      assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE sale_confirmation_id=$1 AND message_type='pago_apartado'", [v]), 1);
    });
  });

  await test("estados: si el aviso falla, el cobro no, y lo ve un admin", async () => {
    const PASOS = [["pago_apartado", "pendiente_pago", "autorizada"],
      ["pago_cobrado", "captura_pendiente", "cobrada"], ["pago_cancelado", "autorizada", "cancelada"]] as const;
    for (const [aviso, de, a] of PASOS)
      await sinRastro(async () => {
        const v = await nuevaVenta({ chat });
        const o = await ordenDentro(v, de, a === "cobrada" ? { monto_capturado: 15000 } : {});
        // Otra alerta abierta de la misma orden no tapa esta, ni esta tapa a la otra.
        await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('inconsistencia', $1)", [o]);
        await fallarAlInsertar("messages", `NEW.message_type = '${aviso}'`);
        await db.query(cambiar, [o, de, a, "prueba.aviso", null]);
        assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]), a);
        assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [v]),
          { autorizada: "pending_confirmation", cobrada: "completed", cancelada: "cancelled" }[a]);
        assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE sale_confirmation_id=$1", [v]), 0);
        assert.deepEqual((await db.query(`SELECT tipo, detalle, atendida_at FROM pagos_alertas
          WHERE orden_id=$1 AND tipo <> 'inconsistencia'`, [o])).rows,
          [{ tipo: "aviso_fallido", detalle: { aviso, sqlstate: "P0001" }, atendida_at: null }]);
      });
  });

  await test("estados: si tampoco se puede alertar del aviso, el cobro sigue", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta({ chat });
      const o = await ordenDentro(v, "captura_pendiente", { monto_capturado: 15000 });
      await fallarAlInsertar("messages", "NEW.message_type = 'pago_cobrado'");
      await db.exec(`CREATE TRIGGER falla_de_prueba BEFORE INSERT ON public.pagos_alertas
        FOR EACH ROW EXECUTE FUNCTION public.falla_de_prueba()`);
      await db.query(cambiar, [o, "captura_pendiente", "cobrada", "operacion.capturar", null]);
      assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]), "cobrada");
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [v]), "completed");
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE orden_id=$1", [o]), 0);
    });
  });

  await test("estados: si la reversa de los avisos se queda a la mitad, el pago sigue cambiando de estado", async () => {
    const partes = (await reversa("20261223220000_pagos_avisos_de_cambios_rollback.sql")).split(/(?=CREATE OR REPLACE FUNCTION )/);
    assert.equal(partes.length, 3, "encabezado y dos funciones");
    await sinRastro(async () => {
      await db.exec(await reversa("20261227000900_pagos_aviso_de_respuesta_rollback.sql"));
      await db.exec(partes[0] + partes[1]);
      const o = await ordenDentro(await nuevaVenta({ chat }), "autorizada");
      await db.query(cambiar, [o, "autorizada", "cancelada", "orden.cancelada", A]);
      assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]), "cancelada");
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE orden_id=$1", [o]), 0);
    });
  });

  await test("estados: aviso_fallido se suma a los tipos de alerta y su reversa lo quita sin perder ninguna", async () => {
    const DE_ANTES = ["fuera_de_banda", "captura_fallida", "captura_atascada", "operacion_atascada", "anulacion_fallida",
      "reembolso_fallido", "autorizacion_vencida", "autorizacion_por_vencer", "vendedor_suspendido", "contracargo",
      "reclamo_abierto", "evento_atascado", "trabajador_sin_latido", "inconsistencia"];
    const alertar = "INSERT INTO pagos_alertas(tipo, orden_id) VALUES ($1, $2)";
    await sinRastro(async () => {
      const o = await ordenDentro(await nuevaVenta(), "cobrada");
      for (const tipo of [...DE_ANTES, "aviso_fallido"]) await db.query(alertar, [tipo, o]);
      // Con los avisos de 20261223220000 puestos se niega: el cuerpo que repone no los conoce y frenaria el pago.
      const vieja = await reversa("20261222140000_pagos_avisos_del_chat_rollback.sql");
      await db.exec("SAVEPOINT freno");
      await assert.rejects(() => db.exec(vieja), /primero la reversa de 20261223220000/);
      await db.exec("ROLLBACK TO SAVEPOINT freno");
      // Y la de esos avisos, mientras la respuesta a un reclamo pida el suyo.
      const cambios = await reversa("20261223220000_pagos_avisos_de_cambios_rollback.sql");
      await assert.rejects(() => db.exec(cambios), /primero la reversa de 20261227000900/);
      await db.exec("ROLLBACK TO SAVEPOINT freno");
      await db.exec(await reversa("20261227000900_pagos_aviso_de_respuesta_rollback.sql"));
      await db.exec(cambios);
      await db.exec(vieja);
      assert.deepEqual((await db.query("SELECT tipo, nota FROM pagos_alertas WHERE orden_id=$1 AND atendida_at IS NOT NULL",
        [o])).rows, [{ tipo: "inconsistencia", nota: "era aviso_fallido" }]);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE orden_id=$1", [o]), 15);
      const p = await ordenDentro(await nuevaVenta(), "cobrada");
      for (const tipo of DE_ANTES) await db.query(alertar, [tipo, p]);
      await fallaCon(alertar, ["aviso_fallido", p], "23514");
      // La migracion se niega a entrar si los tipos vivos son otros.
      const freno = bloque(await migration("20261222140000_pagos_avisos_del_chat.sql"), "freno");
      await db.exec(freno);
      await db.exec(`ALTER TABLE pagos_alertas DROP CONSTRAINT pagos_alertas_tipo_check,
        ADD CONSTRAINT pagos_alertas_tipo_check CHECK (tipo <> 'otro')`);
      await assert.rejects(() => db.exec(freno), /los tipos de alerta vivos no son los revisados/);
    });
  });

  await test("estados: guardia de la venta protegida", async () => {
    const v = await nuevaVenta(); const o = await ordenFijada(v, "autorizada");
    await rejectsHint(() => asActor(A, "SELECT confirmar_venta($1)", [v]), "PT409", "usa_codigo_entrega");
    await rejectsHint(() => asActor(A, "UPDATE sale_confirmations SET status='cancelled', cancelled_by=$2, cancelled_at=now() WHERE id=$1", [v, A]), "PT409", "usa_cancelar_orden");
    await rejectsHint(() => asActor(B, "UPDATE sale_confirmations SET status='cancelled', cancelled_by=$2, cancelled_at=now() WHERE id=$1", [v, B]), "PT409", "usa_cancelar_orden");
    await rejectsHint(() => db.query("UPDATE sale_confirmations SET modo_cobro='directo' WHERE id=$1", [v]), "PT409", "modo_cobro_inmutable");
    // Por el canal de servicio o como dueno (otras funciones, confirm_sale heredada) tampoco.
    await rejectsHint(() => db.query("UPDATE sale_confirmations SET buyer_confirmed=true WHERE id=$1", [v]), "PT409", "usa_codigo_entrega");
    await rejectsHint(() => db.query("UPDATE sale_confirmations SET status='completed' WHERE id=$1", [v]), "PT409", "usa_codigo_entrega");
    await rejectsHint(() => db.query("UPDATE sale_confirmations SET status='expired' WHERE id=$1", [v]), "PT409", "usa_cancelar_orden");
    assert.equal(await scalar("SELECT status::text || modo_cobro FROM sale_confirmations WHERE id=$1", [v]), "pending_confirmationprotegido");
    const d = await nuevaVenta({ comprador: E });                 // venta directa: sigue igual
    assert.equal((await asActor(E, "SELECT confirmar_venta($1)", [d])).success, true);
    assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [d]), "completed");
    // Sin orden viva, la venta protegida se puede cancelar como siempre (pero no confirmar).
    await retirar(o);
    await rejectsHint(() => asActor(A, "SELECT confirmar_venta($1)", [v]), "PT409", "usa_codigo_entrega");
    await asActor(A, "UPDATE sale_confirmations SET status='cancelled', cancelled_by=$2, cancelled_at=now() WHERE id=$1", [v, A]);
    assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [v]), "cancelled");
    // directo -> protegido es el unico cambio de modo sin la bandera (el cliente no tiene UPDATE).
    const x = await nuevaVenta();
    await db.query("UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [x]);
    await rejectsHint(() => db.query("UPDATE sale_confirmations SET modo_cobro='directo' WHERE id=$1", [x]), "PT409", "modo_cobro_inmutable");
    await db.query("SELECT set_config('vicino.pagos_sistema','on',false)");
    await db.query("UPDATE sale_confirmations SET status='cancelled', cancelled_at=now() WHERE id=$1", [x]);
    await db.query("SELECT set_config('vicino.pagos_sistema','off',false)");
  });
}
