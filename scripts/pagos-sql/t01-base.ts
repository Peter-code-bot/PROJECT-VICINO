/** T-01 (tablas, permisos, semilla y llave del codigo): las seis pruebas "base: ...". El runner
 * scripts/test-pago-al-recibir-sql.ts aplica BASE (con las demas migraciones de pagos) antes. */
import assert from "node:assert/strict";
import {
  A, B, C, D, E, TABLAS_PAGOS, asActor, asAnon, asService, bloque, cuentaPiloto, db, fallaCon, forzarOrden,
  migration, nuevaVenta, ordenFijada, rejects, rejectsHint, retirar, scalar, sinRastro, test,
} from "./base";

/** La migracion de T-01; el runner la pone primera en su lista de migraciones. */
export const BASE = "20261217090000_pagos_base.sql";

export async function pruebasBase(): Promise<void> {
  await test("base: tercero y anon no leen ni escriben", async () => {
    const o = await ordenFijada(await nuevaVenta(), "pendiente_pago");
    assert.equal(await asActor(C, "SELECT count(*)::int FROM ordenes_pago"), 0);
    assert.equal(await asActor(A, "SELECT count(*)::int FROM ordenes_pago WHERE id=$1", [o]), 1);
    for (const t of ["ordenes_codigo_entrega","pagos_operaciones","pagos_eventos","pagos_contracargos",
                     "pagos_alertas","pagos_latido","pagos_categorias"])
      await rejects(() => asActor(A, `SELECT count(*) FROM ${t}`), "42501");
    await rejects(() => asAnon("SELECT count(*) FROM ordenes_pago"), "42501");
    await rejects(() => asActor(A, "UPDATE ordenes_pago SET estado='cobrada' WHERE id=$1", [o]), "42501");
    // anon no lee ninguna tabla de pagos y las partes no escriben en ninguna.
    for (const t of TABLAS_PAGOS) {
      await rejects(() => asAnon(`SELECT count(*) FROM ${t}`), "42501");
      await rejects(() => asActor(A, `DELETE FROM ${t}`), "42501");
    }
    await rejects(() => asActor(A, "INSERT INTO ordenes_historial(orden_id,a,evento) VALUES($1,'cobrada','x')", [o]), "42501");
    await rejects(() => asActor(B, "UPDATE pagos_cuentas_vendedor SET habilitado_piloto=true WHERE user_id=$1", [B]), "42501");
    // El canal de servicio solo lee (el panel /admin/pagos usa la clave de servicio): escribe por RPC.
    assert.equal(await asService("SELECT count(*)::int FROM ordenes_pago WHERE id=$1", [o]), 1);
    for (const t of TABLAS_PAGOS)
      assert.equal(typeof await asService(`SELECT count(*)::int FROM ${t}`), "number", `service_role no lee ${t}`);
    await rejects(() => asService("INSERT INTO ordenes_pago(estado) VALUES('pendiente_pago')"), "42501");
    await rejects(() => asService("UPDATE ordenes_pago SET estado='cobrada' WHERE id=$1", [o]), "42501");
    await rejects(() => asService("DELETE FROM ordenes_pago WHERE id=$1", [o]), "42501");
    await rejects(() => asService("TRUNCATE ordenes_pago"), "42501");
    await rejects(() => asService("INSERT INTO ordenes_historial(orden_id,a,evento) VALUES($1,'cobrada','x')", [o]), "42501");
    await rejects(() => asService("UPDATE ordenes_historial SET evento='orden.otra' WHERE orden_id=$1", [o]), "42501");
    await rejects(() => asService("DELETE FROM ordenes_historial WHERE orden_id=$1", [o]), "42501");
    // El DO $verify$ de la migracion pasa tal cual y aborta ante cada permiso o ajuste de mas.
    const verificacion = bloque(await migration(BASE), "verify");
    await db.exec(verificacion);
    for (const romper of [
      "ALTER PUBLICATION supabase_realtime ADD TABLE public.ordenes_pago",
      "GRANT SELECT (capture_before) ON public.ordenes_pago TO authenticated",
      "REVOKE SELECT (estado) ON public.ordenes_pago FROM authenticated",
      "GRANT SELECT (estado) ON public.ordenes_pago TO anon",
      "GRANT INSERT (nota) ON public.pagos_alertas TO authenticated",
      "GRANT DELETE ON public.ordenes_historial TO anon",
      "GRANT UPDATE (modo_cobro) ON public.sale_confirmations TO authenticated",
      "ALTER TABLE public.ordenes_codigo_entrega DISABLE ROW LEVEL SECURITY",
      "GRANT EXECUTE ON FUNCTION public.pagos_historial_inmutable() TO authenticated",
      "GRANT USAGE ON SEQUENCE public.ordenes_historial_id_seq TO anon",
      "ALTER TABLE public.ordenes_historial DISABLE TRIGGER pagos_historial_inmutable",
      "DELETE FROM vault.secrets WHERE name = 'pagos_codigo_llave'",
      "UPDATE vault.secrets SET secret = 'corta' WHERE name = 'pagos_codigo_llave'",
      // service_role: solo SELECT en las 11 de la base y nada que escriba en la secuencia.
      "GRANT INSERT ON public.ordenes_pago TO service_role",
      "GRANT UPDATE (estado) ON public.ordenes_pago TO service_role",
      "GRANT DELETE ON public.ordenes_historial TO service_role",
      "GRANT TRUNCATE ON public.pagos_eventos TO service_role",
      "GRANT REFERENCES (id) ON public.pagos_alertas TO service_role",
      "GRANT TRIGGER ON public.pagos_latido TO service_role",
      "GRANT USAGE ON SEQUENCE public.ordenes_historial_id_seq TO service_role",
      "GRANT UPDATE ON SEQUENCE public.ordenes_historial_id_seq TO service_role",
      "REVOKE SELECT ON public.pagos_categorias FROM service_role",
    ]) {
      await sinRastro(async () => {
        await db.exec(romper);
        await rejects(() => db.exec(verificacion), "P0001");
      });
    }
    await retirar(o);
  });

  await test("base: las partes no ven columnas del proveedor", async () => {
    for (const c of ["proveedor","cuenta_externa_id","pago_externo_id","capture_before"])
      await rejects(() => asActor(A, `SELECT ${c} FROM ordenes_pago`), "42501");
    await rejects(() => asActor(B, "SELECT cuenta_externa_id FROM pagos_cuentas_vendedor"), "42501");
    assert.equal(await asActor(B, "SELECT habilitado_piloto FROM pagos_cuentas_vendedor"), true);
    assert.equal(await asActor(C, "SELECT count(*)::int FROM pagos_cuentas_vendedor"), 0);
    await rejects(() => asActor(A, "SELECT codigo_en_chat FROM ordenes_reclamos"), "42501");
    // Lo del contrato si se lee: montos, estado y plazos para las dos partes.
    const o = await ordenFijada(await nuevaVenta(), "autorizada");
    assert.equal(await asActor(A, "SELECT monto_autorizado FROM ordenes_pago WHERE id=$1", [o]), 15000);
    assert.equal(await asActor(B, "SELECT estado FROM ordenes_pago WHERE id=$1", [o]), "autorizada");
    assert.equal(await asActor(B, "SELECT entregar_antes_de IS NOT NULL FROM ordenes_pago WHERE id=$1", [o]), true);
    for (const c of ["resuelto_por", "nota_admin"])
      await rejects(() => asActor(B, `SELECT ${c} FROM ordenes_reclamos`), "42501");
    // Cada vendedor ve solo su fila.
    await cuentaPiloto({ user: E, estado: "pendiente", puedeCobrar: false, habilitado: false, ok: 0, cuenta: null });
    assert.equal(await asActor(B, "SELECT count(*)::int FROM pagos_cuentas_vendedor"), 1);
    assert.equal(await asActor(E, "SELECT habilitado_piloto FROM pagos_cuentas_vendedor"), false);
    await db.query("DELETE FROM pagos_cuentas_vendedor WHERE user_id=$1", [E]);
    await retirar(o);
  });

  await test("base: restricciones de dinero y unicidad", async () => {
    const cobrada = await ordenFijada(await nuevaVenta(), "cobrada"); // 15000 autorizado y capturado
    const autorizada = await ordenFijada(await nuevaVenta(), "autorizada");
    await rejects(() => forzarOrden(cobrada, { monto_capturado: 15001 }), "23514");
    await rejects(() => forzarOrden(cobrada, { monto_reembolsado: 15001 }), "23514");
    await rejects(() => forzarOrden(autorizada, { monto_reembolsado: 1 }), "23514"); // sin captura no hay reembolso
    await rejects(() => forzarOrden(cobrada, { tipo_entrega: "envio" }), "23514");
    await rejects(() => forzarOrden(cobrada, { monto_envio: 100, monto_autorizado: 15100 }), "23514");
    await rejects(() => forzarOrden(cobrada, { comision_vicino: 100 }), "23514");
    await rejects(() => forzarOrden(autorizada, { monto_autorizado: 14000 }), "23514");
    await rejects(() => forzarOrden(autorizada, { monto_producto: 0, monto_autorizado: 0 }), "23514");
    await rejects(() => forzarOrden(autorizada, { estado: "pagada" }), "23514");
    // Una orden por venta y un pago externo por proveedor.
    const venta = await scalar("SELECT sale_confirmation_id FROM ordenes_pago WHERE id=$1", [autorizada]);
    await rejects(() => ordenFijada(venta, "pendiente_pago"), "23505");
    const pago = await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id=$1", [cobrada]);
    const otraVenta = await nuevaVenta();
    await rejects(() => ordenFijada(otraVenta, "autorizada", { pago_externo_id: pago }), "23505");
    await sinRastro(async () => {
      const operacion = "INSERT INTO pagos_operaciones(orden_id,tipo,monto,estado) VALUES($1,$2,15000,$3)";
      await db.query(operacion, [cobrada, "capturar", "ok"]);
      await fallaCon(operacion, [cobrada, "capturar", "ok"], "23505");
      await db.query(operacion, [cobrada, "anular", "pendiente"]);
      await fallaCon(operacion, [cobrada, "anular", "pendiente"], "23505");
      await db.query(operacion, [cobrada, "reservar", "ok"]);
      await fallaCon(operacion, [cobrada, "reservar", "ok"], "23505");
      await db.query(operacion, [cobrada, "capturar", "fallo"]); // los fallos se acumulan
      await db.query(operacion, [cobrada, "capturar", "fallo"]);
      await fallaCon(operacion, [cobrada, "cobrar", "pendiente"], "23514");
      const evento = `INSERT INTO pagos_eventos(proveedor,evento_externo_id,tipo,cuenta_externa_id,objeto_id,livemode)
        VALUES($1,$2,'pago.capturado','acct_falso_B','pi_falso',false)`;
      await db.query(evento, ["falso", "evt_1"]);
      await fallaCon(evento, ["falso", "evt_1"], "23505");
      await db.query(evento, ["stripe", "evt_1"]); // el id externo es unico por proveedor
      const codigo = "INSERT INTO ordenes_codigo_entrega(orden_id,codigo_hmac,vence_at,revelaciones) VALUES($1,$2,now()+interval '1 hour',$3)";
      await fallaCon(codigo, [autorizada, "123456", 1], "23514"); // el codigo nunca se guarda en claro
      await fallaCon(codigo, [autorizada, "a".repeat(64), 11], "23514");
      await db.query(codigo, [autorizada, "a".repeat(64), 10]);
      const reclamo = "INSERT INTO ordenes_reclamos(orden_id,motivo,descripcion,evidencia) VALUES($1,$2,$3,$4::text::text[])";
      await fallaCon(reclamo, [cobrada, "no_recibido", "corto", "{}"], "23514");
      await fallaCon(reclamo, [cobrada, "no_recibido", "No llego el producto", "{a,b,c,d}"], "23514");
      await fallaCon(reclamo, [cobrada, "arrepentido", "No llego el producto", "{}"], "23514");
      await db.query(reclamo, [cobrada, "no_recibido", "No llego el producto", "{a,b,c}"]);
      await fallaCon(reclamo, [cobrada, "danado", "Llego roto el producto", "{}"], "23505"); // uno abierto por orden
      const alerta = "INSERT INTO pagos_alertas(tipo,orden_id,cuenta_id) VALUES($1,$2,$3)";
      await db.query(alerta, ["trabajador_sin_latido", null, null]);
      await fallaCon(alerta, ["trabajador_sin_latido", null, null], "23505");
      await db.query(alerta, ["captura_fallida", cobrada, null]);
      await fallaCon(alerta, ["captura_fallida", cobrada, null], "23505");
      await db.query(alerta, ["captura_fallida", autorizada, null]);
      await db.query("UPDATE pagos_alertas SET atendida_at=now() WHERE tipo='trabajador_sin_latido'");
      await db.query(alerta, ["trabajador_sin_latido", null, null]); // atendida la anterior, otra puede abrir
      await fallaCon(alerta, ["inventada", null, null], "23514");
      const contracargo = "INSERT INTO pagos_contracargos(orden_id,proveedor,contracargo_externo_id,monto) VALUES($1,'falso',$2,15000)";
      await db.query(contracargo, [cobrada, "du_1"]);
      await fallaCon(contracargo, [cobrada, "du_1"], "23505");
      // Varias cuentas antes del alta (sin cuenta externa, B5), pero cada cuenta externa una vez.
      const cuenta = "INSERT INTO pagos_cuentas_vendedor(user_id,proveedor,cuenta_externa_id) VALUES($1,'falso',$2)";
      await db.query(cuenta, [C, null]);
      await db.query(cuenta, [E, null]);
      await fallaCon(cuenta, [D, "acct_falso_B"], "23505");
      await fallaCon(cuenta, [B, null], "23505"); // una fila por vendedor
    });
    await retirar(cobrada, autorizada);
  });

  await test("base: bitacora solo de insercion", async () => {
    const o = await ordenFijada(await nuevaVenta(), "pendiente_pago");
    const h = await scalar(`INSERT INTO ordenes_historial(orden_id,de,a,evento,actor_id,datos)
      VALUES($1,NULL,'pendiente_pago','orden.creada',$2,'{"origen":"prueba"}') RETURNING id`, [o, A]);
    await rejectsHint(() => db.query("UPDATE ordenes_historial SET evento='orden.otra' WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.query("DELETE FROM ordenes_historial WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.query("UPDATE ordenes_historial SET actor_id=NULL, datos='{}' WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.query("UPDATE ordenes_historial SET actor_id=$2 WHERE id=$1", [h, B]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.exec("TRUNCATE ordenes_historial"), "42501", "bitacora_inmutable");
    // La clave de servicio no llega al disparador: no tiene UPDATE ni DELETE (primera prueba).
    await db.query("UPDATE ordenes_historial SET actor_id=NULL WHERE id=$1", [h]); // la baja (T-06) quita el actor
    assert.equal(await scalar("SELECT actor_id FROM ordenes_historial WHERE id=$1", [h]), null);
    assert.equal(await scalar("SELECT datos->>'origen' FROM ordenes_historial WHERE id=$1", [h]), "prueba");
    await rejects(() => db.query("INSERT INTO ordenes_historial(orden_id,a,evento) VALUES($1,'pagada','x')", [o]), "23514");
    // Las partes ven la bitacora de su orden sin datos ni actor; un tercero no la ve.
    assert.equal(await asActor(A, "SELECT evento FROM ordenes_historial WHERE orden_id=$1", [o]), "orden.creada");
    assert.equal(await asActor(B, "SELECT a FROM ordenes_historial WHERE orden_id=$1", [o]), "pendiente_pago");
    assert.equal(await asActor(C, "SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1", [o]), 0);
    for (const c of ["datos", "actor_id"])
      await rejects(() => asActor(A, `SELECT ${c} FROM ordenes_historial`), "42501");
    await retirar(o);
  });

  await test("base: modo_cobro legible y sin UPDATE de cliente", async () => {
    const v = await nuevaVenta();
    assert.equal(await asActor(A, "SELECT modo_cobro FROM sale_confirmations WHERE id=$1", [v]), "directo");
    await rejects(() => asActor(A, "UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
    await rejects(() => asActor(B, "UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
    await rejects(() => asAnon("UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
    // El GRANT es por columna: no depende del SELECT de tabla que este fixture da en sale_confirmations.
    assert.match(await scalar(`SELECT attacl::text FROM pg_attribute
      WHERE attrelid='public.sale_confirmations'::regclass AND attname='modo_cobro'`), /authenticated=r\//);
    // Solo 'directo' o 'protegido' (con la bandera de pagos encendida para no topar con guardias).
    await sinRastro(async () => {
      await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
      await fallaCon("UPDATE sale_confirmations SET modo_cobro='mixto' WHERE id=$1", [v], "23514");
    });
  });

  await test("base: semilla de categorias y llave del codigo", async () => {
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias"), 30);
    assert.equal(await scalar("SELECT permitida FROM pagos_categorias WHERE slug='vehiculos'"), false);
    assert.deepEqual((await db.query("SELECT slug FROM pagos_categorias WHERE clase_plazo='comida' ORDER BY 1"))
      .rows.map((r: any) => r.slug), ["alimentos-mayoreo", "comida", "postres"]);
    assert.equal(await scalar("SELECT length(secret) FROM vault.secrets WHERE name='pagos_codigo_llave'"), 64);
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias WHERE permitida"), 29);
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias WHERE slug IN ('eventos','otros','empleos')"), 0);
    // Una sola fila de latido.
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_latido"), 1);
    await rejects(() => db.query("INSERT INTO pagos_latido(id) VALUES(false)"), "23514");
    await rejects(() => db.query("INSERT INTO pagos_latido(id) VALUES(true)"), "23505");
    // Volver a correr el bloque de la llave no la cambia: solo la crea si falta.
    const huella = "SELECT md5(string_agg(id::text || secret, ',')) FROM vault.secrets WHERE name='pagos_codigo_llave'";
    const antes = await scalar(huella);
    await db.exec(bloque(await migration(BASE), "llave"));
    assert.equal(await scalar(huella), antes);
    assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name='pagos_codigo_llave'"), 1);
  });
}
