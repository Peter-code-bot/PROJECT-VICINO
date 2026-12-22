/** T-06 (cambios a la venta, la baja y el chat): expire_stale_confirmations sin ventas con orden viva,
 * delete_user_data con el chequeo de pagos, la guardia del borrado de ventas y el filtro del codigo
 * en el chat. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  A, B, C, actorDentro, cerrarVenta, chat, chatEntre, cuentaPiloto, db, fallaConHint, fallarAlInsertar, forzarOrden, hace,
  migration, nuevaVenta, ordenDentro, rejectsHint, retirar, scalar, servicioDentro, sinRastro, test, tramo,
} from "./base";

export const VENTA_Y_CHAT_MIGRACION = "20261217090500_pagos_cambios_venta_y_chat.sql";
export const DISPARADORES_T06: readonly (readonly [string, string])[] = [
  ["sale_confirmations", "pagos_guardia_borrado_venta"],
  ["messages", "zz_pagos_codigo_en_chat"],
];
/** Funciones que la reversa deja, pero sin la mencion de pagos. */
export const SIN_PAGOS_TRAS_REVERSA: readonly (readonly [string, string])[] = [
  ["delete_user_data", "pagos_bloquea_baja"],
  ["expire_stale_confirmations", "modo_cobro"],
];

/** Antes de las migraciones de pagos: la delete_user_data vigente (la ultima es la de
 * 20261215200000, seccion 6, con la guardia del ultimo admin; solo se prueba su camino de
 * rechazo) y la FK en cascada de sale_confirmations.product_id de 20260505000001, como en
 * produccion. */
export async function prepararT06(): Promise<void> {
  const permisos = await migration("20261215200000_permisos_admin_moderador_y_bitacora.sql");
  await db.exec(tramo(permisos, "CREATE OR REPLACE FUNCTION public.delete_user_data(target_user_id uuid)",
    "-- 7. Verificacion en la misma transaccion"));
  const cascada = await migration("20260505000001_fix_delete_user_cascade.sql");
  await db.exec(tramo(cascada, "ALTER TABLE sale_confirmations DROP CONSTRAINT sale_confirmations_product_id_fkey",
    "ALTER TABLE reviews DROP CONSTRAINT reviews_product_id_fkey"));
}

const AVISO = "Código oculto: nunca compartas tu código de Pago al recibir.";
const mandar = (autor: string, texto: string, chatId = chat): Promise<string> =>
  actorDentro(autor, "INSERT INTO messages(chat_id, autor_id, texto) VALUES ($1,$2,$3) RETURNING id", [chatId, autor, texto]);
const textoDe = (m: string): Promise<string> => scalar("SELECT texto FROM messages WHERE id=$1", [m]);
const congelado = (o: string): Promise<boolean> =>
  scalar("SELECT congelado FROM ordenes_codigo_entrega WHERE orden_id=$1", [o]);
const enChat = (o: string): Promise<number> =>
  scalar("SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1 AND evento='codigo_en_chat'", [o]);
const ancho = (s: string): string => [...s].map((d) => String.fromCharCode(65296 + Number(d))).join("");

/** Libera el chat de A y B (una venta pendiente por chat) y deja ahi una orden autorizada con su
 * codigo revelado por A. */
async function liberarChat(): Promise<void> {
  const pendientes = (await db.query(`SELECT id FROM sale_confirmations
    WHERE chat_id=$1 AND status='pending_confirmation'`, [chat])).rows as { id: string }[];
  for (const p of pendientes) await cerrarVenta(p.id);
}

async function ordenEnChat(): Promise<{ orden: string; codigo: string }> {
  await liberarChat();
  const orden = await ordenDentro(await nuevaVenta({ chat }), "autorizada");
  const r = await actorDentro(A, "SELECT revelar_codigo_entrega($1)", [orden]);
  assert.match(r.codigo, /^[0-9]{6}$/);
  return { orden, codigo: r.codigo };
}

/** Ordenes donde la persona es parte (las de otras pruebas se quedan confirmadas). */
const ordenesDe = (u: string): Promise<string[]> => db.query(
  "SELECT id FROM ordenes_pago WHERE buyer_id=$1 OR seller_id=$1", [u]).then((r) => r.rows.map((x: any) => x.id));

export async function pruebasVentaYChat(): Promise<void> {
  await test("expire_stale_confirmations vence la protegida cuya orden ya termino", async () => {
    await sinRastro(async () => {
      const conOrden = async (estado: string): Promise<string> => {
        const venta = await nuevaVenta();
        await ordenDentro(venta, estado);
        return venta;
      };
      const viejas: Array<[string, string]> = [];
      for (const estado of ["cancelada", "expirada", "reembolsada"]) viejas.push([await conOrden(estado), "expired"]);
      for (const estado of ["pendiente_pago", "autorizada", "captura_pendiente", "captura_fallida", "en_disputa", "cobrada"])
        viejas.push([await conOrden(estado), "pending_confirmation"]);
      // Protegida sin una orden a la vista: se esta creando en otra sesion. No se toca.
      const sinOrden = await nuevaVenta();
      await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
      await db.query("UPDATE sale_confirmations SET modo_cobro = 'protegido' WHERE id=$1", [sinOrden]);
      await db.query("SELECT set_config('vicino.pagos_sistema', 'off', true)");
      viejas.push([sinOrden, "pending_confirmation"]);
      const reciente = await conOrden("reembolsada");
      await db.query("UPDATE sale_confirmations SET created_at = now() - interval '73 hours' WHERE id = ANY($1)",
        [viejas.map(([venta]) => venta)]);
      // Como la llama expire-confirmations. En Supabase service_role ya tiene estos permisos; aqui la tabla nace
      // antes de los permisos por defecto.
      await db.query("GRANT SELECT, UPDATE ON sale_confirmations TO service_role");
      await servicioDentro("SELECT expire_stale_confirmations()");
      for (const [venta, esperado] of [...viejas, [reciente, "pending_confirmation"] as const])
        assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [venta]), esperado);
    });
  });

  await test("expire_stale_confirmations no toca una venta con orden viva", async () => {
    await sinRastro(async () => {
      const protegida = await nuevaVenta();
      const orden = await ordenDentro(protegida, "autorizada");
      const directa = await nuevaVenta();
      await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
      await db.query("UPDATE sale_confirmations SET created_at = now() - interval '73 hours' WHERE id = ANY($1)",
        [[protegida, directa]]);
      await db.query("SELECT set_config('vicino.pagos_sistema', 'off', true)");
      assert.ok(await scalar("SELECT expire_stale_confirmations()") >= 1);
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [directa]), "expired");
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [protegida]), "pending_confirmation");
      assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [orden]), "autorizada");
    });
  });

  await test("baja con orden reciente", async () => {
    await sinRastro(async () => {
      for (const f of ["pagos_bloquea_baja(uuid)", "pagos_anonimizar_usuario(uuid)"])
        for (const rol of ["anon", "authenticated", "service_role"])
          assert.equal(await scalar("SELECT has_function_privilege($1, $2, 'EXECUTE')", [rol, `public.${f}`]), false, f);
      await retirar(...await ordenesDe(B));
      await ordenDentro(await nuevaVenta(), "cobrada", { cerrada_at: hace(240), cobrada_at: hace(240) });
      assert.equal(await scalar("SELECT pagos_bloquea_baja($1)", [B]), true);
      await rejectsHint(() => servicioDentro("SELECT delete_user_data($1)", [B]), "PT409", "cuenta_con_ordenes");
      assert.equal(await scalar("SELECT count(*)::int FROM profiles WHERE id=$1", [B]), 1);
      // Una orden viva tambien bloquea, aunque sea de hoy.
      const viva = await ordenDentro(await nuevaVenta({ comprador: C }), "pendiente_pago");
      await retirar(...(await ordenesDe(B)).filter((o) => o !== viva));
      assert.equal(await scalar("SELECT pagos_bloquea_baja($1)", [C]), true);
      assert.equal(await scalar("SELECT pagos_bloquea_baja($1)", [B]), true);
      await retirar(viva);
      assert.equal(await scalar("SELECT pagos_bloquea_baja($1)", [B]), false);
    });
  });

  await test("baja a los 120 dias", async () => {
    await sinRastro(async () => {
      await cuentaPiloto({ user: A, cuenta: "acct_falso_A" });
      await retirar(...await ordenesDe(A));
      await liberarChat();
      const orden = await ordenDentro(await nuevaVenta({ chat }), "cobrada",
        { cerrada_at: hace(130 * 24), cobrada_at: hace(131 * 24), creada_at: hace(132 * 24) });
      await db.query(`INSERT INTO ordenes_reclamos(orden_id, motivo, descripcion, evidencia, respuesta, estado)
        VALUES ($1, 'danado', 'llego roto el producto', '{reclamos/x/1.jpg}', 'lo mande bien empacado', 'resuelto')`, [orden]);
      await db.query(`INSERT INTO ordenes_historial(orden_id, evento, actor_id) VALUES
        ($1, 'codigo.revelado', $2), ($1, 'orden.creada', $3)`, [orden, A, B]);
      assert.equal(await scalar("SELECT pagos_bloquea_baja($1)", [A]), false);
      const todas = (await ordenesDe(A)).length;
      assert.equal(await scalar("SELECT pagos_anonimizar_usuario($1)", [A]), todas);
      assert.deepEqual((await db.query("SELECT buyer_id, seller_id, chat_id FROM ordenes_pago WHERE id=$1", [orden])).rows[0],
        { buyer_id: null, seller_id: B, chat_id: null });
      assert.deepEqual((await db.query("SELECT descripcion, respuesta, evidencia FROM ordenes_reclamos WHERE orden_id=$1",
        [orden])).rows[0], { descripcion: "[eliminado por baja]", respuesta: "[eliminado por baja]", evidencia: [] });
      assert.deepEqual((await db.query("SELECT evento, actor_id FROM ordenes_historial WHERE orden_id=$1 ORDER BY id",
        [orden])).rows, [{ evento: "codigo.revelado", actor_id: null }, { evento: "orden.creada", actor_id: B }]);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_cuentas_vendedor WHERE user_id=$1", [A]), 0);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_cuentas_vendedor WHERE cuenta_externa_id='acct_falso_A'"), 1);
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_pago WHERE buyer_id=$1 OR seller_id=$1", [A]), 0);
      assert.equal(await scalar("SELECT pagos_anonimizar_usuario($1)", [A]), 0);
    });
  });

  await test("borrar producto con orden viva", async () => {
    await sinRastro(async () => {
      const producto = async (): Promise<string> => scalar(`INSERT INTO products_services(id, creador_id, titulo, categoria, precio)
        VALUES ($1, $2, 'Lampara', 'ropa', 150) RETURNING id`, [randomUUID(), B]);
      const p1 = await producto();
      const venta1 = await nuevaVenta({ producto: p1 });
      const viva = await ordenDentro(venta1, "autorizada");
      await fallaConHint("DELETE FROM products_services WHERE id=$1", [p1], "PT409", "venta_con_orden_viva");
      await fallaConHint("DELETE FROM sale_confirmations WHERE id=$1", [venta1], "PT409", "venta_con_orden_viva");
      assert.equal(await scalar("SELECT count(*)::int FROM products_services WHERE id=$1", [p1]), 1);
      assert.equal(await scalar("SELECT sale_confirmation_id FROM ordenes_pago WHERE id=$1", [viva]), venta1);
      const p2 = await producto();
      const venta2 = await nuevaVenta({ producto: p2 });
      const terminal = await ordenDentro(venta2, "cancelada");
      await db.query("DELETE FROM products_services WHERE id=$1", [p2]);
      assert.equal(await scalar("SELECT count(*)::int FROM sale_confirmations WHERE id=$1", [venta2]), 0);
      assert.deepEqual((await db.query("SELECT sale_confirmation_id, estado FROM ordenes_pago WHERE id=$1", [terminal])).rows[0],
        { sale_confirmation_id: null, estado: "cancelada" });
    });
  });

  await test("filtro del chat", async () => {
    await sinRastro(async () => {
      const { orden, codigo } = await ordenEnChat();
      const espaciado = `${codigo.slice(0, 2)} ${codigo.slice(2, 4)} ${codigo.slice(4)}`;
      const m1 = await mandar(A, `te paso el codigo ${espaciado}`);
      assert.equal(await textoDe(m1), AVISO);
      assert.equal(await congelado(orden), true);
      assert.deepEqual((await db.query(`SELECT de, a, actor_id, datos FROM ordenes_historial
        WHERE orden_id=$1 AND evento='codigo_en_chat'`, [orden])).rows, [{ de: null, a: null, actor_id: A, datos: { mensaje: m1 } }]);
      const variantes = [`es ${ancho(codigo)}`, `${codigo.slice(0, 3)}-${codigo.slice(3)}`, `55${codigo}1`,
        `mitad ${ancho(codigo.slice(0, 3))} ${codigo.slice(3)}`];
      for (const v of variantes) assert.equal(await textoDe(await mandar(A, v)), AVISO, v);
      assert.equal(await textoDe(await mandar(B, `dame el ${codigo}`)), AVISO);
      assert.equal(await enChat(orden), 2 + variantes.length);
      // Lo que pasa igual.
      const otroNumero = codigo === "000000" ? "111111" : "000000";
      for (const t of ["nos vemos a las 5 en el parque", `mi numero es ${otroNumero}`])
        assert.equal(await textoDe(await mandar(A, t)), t);
      const otroChat = await chatEntre(A, C);
      assert.equal(await textoDe(await mandar(A, `el ${codigo}`, otroChat)), `el ${codigo}`);
      const digito = codigo.includes("7") ? "3" : "7";
      const largo = digito.repeat(500);
      assert.equal(await textoDe(await mandar(A, largo)), largo);
      // Un mensaje del sistema no es user_text.
      const sistema = await scalar(`INSERT INTO messages(chat_id, autor_id, texto, message_type)
        VALUES ($1, $2, $3, 'pago_cobrado') RETURNING id`, [chat, B, `aviso ${codigo}`]);
      assert.equal(await textoDe(sistema), `aviso ${codigo}`);
      assert.equal(await enChat(orden), 2 + variantes.length);
      // Con la orden ya cobrada el codigo no esta vigente.
      await forzarOrden(orden, { estado: "cobrada", monto_capturado: 15000 });
      assert.equal(await textoDe(await mandar(A, `ya ${codigo}`)), `ya ${codigo}`);
      // Un codigo vencido tampoco.
      const dos = await ordenEnChat();
      await db.query("UPDATE ordenes_codigo_entrega SET vence_at = now() - interval '1 minute' WHERE orden_id=$1", [dos.orden]);
      assert.equal(await textoDe(await mandar(A, dos.codigo)), dos.codigo);
      assert.equal(await congelado(dos.orden), false);
    });
  });

  await test("el filtro tapa el codigo aunque no pueda anotarlo", async () => {
    await sinRastro(async () => {
      const { orden, codigo } = await ordenEnChat();
      await fallarAlInsertar("ordenes_historial", "NEW.evento = 'codigo_en_chat'");
      assert.equal(await textoDe(await mandar(A, `el codigo es ${codigo}`)), AVISO);
      assert.equal(await enChat(orden), 0);
    });
  });

  await test("el filtro nunca rompe el chat", async () => {
    await sinRastro(async () => {
      const { orden, codigo } = await ordenEnChat();
      await db.query("DELETE FROM vault.secrets WHERE name='pagos_codigo_llave'");
      const m = await mandar(A, `el codigo es ${codigo}`);
      assert.equal(await textoDe(m), `el codigo es ${codigo}`);
      assert.equal(await congelado(orden), false);
      assert.equal(await enChat(orden), 0);
    });
    // La llave vuelve con el ROLLBACK de sinRastro.
    assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name='pagos_codigo_llave'"), 1);
  });
}
