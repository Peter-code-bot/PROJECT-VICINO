/** Confirmar una venta cuando una de las dos personas bloqueó a la otra (20261231001000), en PGlite: sin red, cuentas ni
 * llaves reales.
 *
 * Corre sobre las migraciones reales del chat, la venta y los pagos (scripts/pagos-sql/base.ts), y cada llamada va con el
 * rol y los claims de una petición. Cuando el bloqueo y la confirmación llegan a la vez:
 * scripts/test-confirmar-venta-dos-conexiones.ts.
 *
 *   pnpm exec tsx scripts/test-confirmar-venta-con-bloqueo-sql.ts */
import assert from "node:assert/strict";
import { aplicar, conOtraLinea, definicion, foto, revertir } from "./lib/probar-migracion";
import {
  A, B, C, actorDentro, cerrarVenta, chat, cuentaPiloto, cuentaPruebas, db, migracionesPagos, migration, montarBase,
  nombreReversa, nuevaVenta, ordenDentro, reversa, rolDentro, scalar, sinRastro, test,
} from "./pagos-sql/base";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const ARCHIVO = "20261231001000_confirmar_venta_con_bloqueo.sql";
const MIGRACION = `supabase/migrations/${ARCHIVO}`;
const REVERSA = `docs/rollback/${nombreReversa(ARCHIVO)}`;
const FIRMA = "public.confirmar_venta(uuid)";

/** A compra y B vende, en su chat. */
const PERSONAS = { "quien compra": A, "quien vende": B } as const;
type Papel = keyof typeof PERSONAS;
const PAPELES = Object.keys(PERSONAS) as Papel[];

const BLOQUEOS: Record<string, readonly [quien: string, a: string] | null> = {
  "sin bloqueo": null, "quien compra bloqueó": [A, B], "quien vende bloqueó": [B, A],
};
/** Cómo estaba la venta cuando se toca «Confirmar». Quien la registra ya confirmó su lado. */
const ESTADOS: Record<string, (venta: string) => Promise<unknown>> = {
  "por confirmar": async () => {},
  completada: (venta) => db.query("UPDATE sale_confirmations SET buyer_confirmed = true, seller_confirmed = true WHERE id = $1", [venta]),
  cancelada: cerrarVenta,
  vencida: (venta) => db.query("UPDATE sale_confirmations SET status = 'expired' WHERE id = $1", [venta]),
  "con Pago al recibir": (venta) => ordenDentro(venta, "autorizada"),
};

const confirmar = (quien: string | null, venta: string) => actorDentro(quien, "SELECT confirmar_venta($1)", [venta]);
/** Lo que manda cancelSale, con la sesión de la persona. */
const cancelar = (quien: string, venta: string) => actorDentro(quien,
  `UPDATE sale_confirmations SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2
    WHERE id = $1 AND status = 'pending_confirmation' RETURNING id`, [venta, quien]);
const bloquear = (quien: string, a: string) =>
  db.query("INSERT INTO user_blocks(blocker_id, blocked_id) VALUES ($1, $2)", [quien, a]);
const ventaDe = (registra: string) => nuevaVenta({ chat, iniciador: registra });

/** [estado, confirmó quien compra, confirmó quien vende, avisos de venta confirmada en el chat] */
const quedo = async (venta: string): Promise<unknown[]> => Object.values((await db.query(`
  SELECT status::text, buyer_confirmed, seller_confirmed, (SELECT count(*)::int FROM messages m
      WHERE m.sale_confirmation_id = s.id AND m.message_type = 'sale_confirmed') AS avisos
    FROM sale_confirmations s WHERE s.id = $1`, [venta])).rows[0] as object);

interface Caso { registra: Papel; estado: string; bloqueo: string; confirma: Papel }
const CASOS: Caso[] = PAPELES.flatMap((registra) => Object.keys(ESTADOS).flatMap((estado) =>
  Object.keys(BLOQUEOS).flatMap((bloqueo) => PAPELES.map((confirma) => ({ registra, estado, bloqueo, confirma })))));

/** Lo que contesta confirmar_venta en cada caso, y cómo deja la venta. */
async function contesta(): Promise<unknown[][]> {
  const vistos: unknown[][] = [];
  for (const { registra, estado, bloqueo, confirma } of CASOS) {
    await sinRastro(async () => {
      const venta = await ventaDe(PERSONAS[registra]);
      await ESTADOS[estado]!(venta);
      const [quien, a] = BLOQUEOS[bloqueo] ?? [];
      if (quien && a) await bloquear(quien, a);
      const respuesta: unknown = await confirmar(PERSONAS[confirma], venta)
        .catch((error: { code: string; hint?: string; message: string }) => [error.code, error.hint ?? error.message]);
      vistos.push([respuesta, ...(await quedo(venta))]);
    });
  }
  return vistos;
}

/** La base de pagos, y lo que ella no trae y aquí hace falta. */
async function preparar(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();
  await db.exec(`
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    -- En Supabase service_role ya lo tiene; aquí la función nace antes de los permisos por defecto.
    GRANT EXECUTE ON FUNCTION public.confirmar_venta(uuid) TO service_role;`);
}

async function main(): Promise<void> {
  await preparar();
  const migracion = await migration(ARCHIVO);
  const [antes, funcionesAntes] = [await contesta(), await foto(db)];

  await test("si la función instalada no es la conocida, o falta lo que usa, no se aplica nada", async () => {
    for (const [cambio, motivo] of [
      [conOtraLinea(await definicion(db, FIRMA)), /FRENO: confirmar_venta no es la conocida/],
      [`ALTER FUNCTION ${FIRMA} RENAME TO otra`, /FRENO: .*no existe/],
      ["ALTER TABLE sale_confirmations RENAME COLUMN modo_cobro TO otra", /FRENO: falta/],
      ["ALTER FUNCTION vicino_guard.bloqueados_conmigo() RENAME TO otra", /FRENO: falta/],
    ] as const) {
      await sinRastro(async () => {
        await db.exec(cambio);
        await assert.rejects(db.exec(migracion), motivo);
      });
    }
  });

  await test("solo cambia confirmar_venta, conserva sus permisos, y aplicarla otra vez no cambia nada", async () => {
    await aplicar(db, MIGRACION);
    const despues = await foto(db);
    const permisos = (funciones: string[]) => funciones.map((funcion) => funcion.split(" | ").at(-1));
    assert.deepEqual(despues.filter((funcion, n) => funcion !== funcionesAntes[n]).map((funcion) => funcion.split(" | ")[0]), ["confirmar_venta(uuid)"]);
    assert.deepEqual(permisos(despues), permisos(funcionesAntes));
    await aplicar(db, MIGRACION);
    assert.deepEqual(await foto(db), despues);
  });

  await test("con un bloqueo en cualquier sentido, a quien le falta confirmar se le rechaza; lo demás contesta como antes", async () => {
    const despues = await contesta();
    let rechazados = 0;
    CASOS.forEach((caso, n) => {
      const cambiaria = caso.estado === "por confirmar" && caso.confirma !== caso.registra;
      if (cambiaria) assert.equal(antes[n]![1], "completed", "sin la regla, la completaba");
      const esperado = cambiaria && caso.bloqueo !== "sin bloqueo"
        ? [["PT404", "Chat no disponible"], "pending_confirmation", caso.registra === "quien compra", caso.registra === "quien vende", 0]
        : antes[n];
      if (esperado !== antes[n]) rechazados++;
      assert.deepEqual(despues[n], esperado, JSON.stringify(caso));
    });
    assert.equal(rechazados, 4);
  });

  await test("al rechazarla no cambia nada de la venta, del chat ni de las dos personas; sin el bloqueo, se confirma", async () => {
    await sinRastro(async () => {
      const venta = await ventaDe(B);
      const todo = async () => (await db.query(`SELECT to_jsonb(s) AS venta, (SELECT to_jsonb(c) FROM chats c WHERE c.id = s.chat_id) AS chat,
          (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM profiles p) AS personas,
          (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM messages m) AS mensajes
        FROM sale_confirmations s WHERE s.id = $1`, [venta])).rows[0];
      await bloquear(B, A);
      const estaba = await todo();
      await assert.rejects(confirmar(A, venta), { code: "PT404", message: "Chat no disponible" });
      assert.deepEqual(await todo(), estaba);
      await db.query("DELETE FROM user_blocks");
      assert.deepEqual(await confirmar(A, venta), { success: true, alreadyConfirmed: false, chat_id: chat });
      assert.deepEqual(await quedo(venta), ["completed", true, true, 1]);
    });
  });

  await test("un bloqueo de cualquiera de las dos con otra persona no cuenta", async () => {
    await sinRastro(async () => {
      for (const [quien, a] of [[A, C], [C, A], [B, C], [C, B]] as const) await bloquear(quien, a);
      const venta = await ventaDe(B);
      assert.equal((await confirmar(A, venta)).success, true);
      assert.deepEqual(await quedo(venta), ["completed", true, true, 1]);
    });
  });

  await test("con un bloqueo, cualquiera de las dos la puede cancelar", async () => {
    for (const quien of [A, B]) {
      await sinRastro(async () => {
        const venta = await ventaDe(B);
        await bloquear(A, B);
        assert.equal(await cancelar(quien, venta), venta);
        assert.equal((await quedo(venta))[0], "cancelled");
      });
    }
  });

  await test("con la cuenta de cualquiera de las dos suspendida, sin bloqueo, se sigue confirmando y cancelando", async () => {
    for (const suspendida of [A, B]) {
      await sinRastro(async () => {
        await db.query("UPDATE profiles SET is_hidden = true WHERE id = $1", [suspendida]);
        const primera = await ventaDe(B);
        assert.equal((await confirmar(A, primera)).success, true);
        assert.equal((await quedo(primera))[0], "completed");
        const segunda = await ventaDe(B);
        assert.equal(await cancelar(suspendida, segunda), segunda);
      });
    }
  });

  await test("a quien no es de la venta se le contesta lo mismo con bloqueo y sin él, y sin sesión no se puede llamar", async () => {
    await sinRastro(async () => {
      const venta = await ventaDe(B);
      for (const hayBloqueo of [false, true]) {
        if (hayBloqueo) await bloquear(A, B);
        await assert.rejects(confirmar(C, venta), { code: "PT404", message: "Confirmacion no disponible" });
        await assert.rejects(confirmar(null, venta), { code: "42501", message: "No autorizado" });
        await assert.rejects(rolDentro("anon", { "request.jwt.claim.role": "anon" }, "SELECT confirmar_venta($1)", [venta]),
          { code: "42501", message: /permission denied/ });
      }
      assert.equal((await quedo(venta))[0], "pending_confirmation");
    });
  });

  await test("la reversa no pisa una versión posterior; si no la hay, deja todo como estaba, y se puede correr dos veces", async () => {
    await sinRastro(async () => {
      await db.exec(conOtraLinea(await definicion(db, FIRMA)));
      await assert.rejects(db.exec((await reversa(nombreReversa(ARCHIVO))).replace(/^(BEGIN|COMMIT);$/gm, "")), /FRENO: confirmar_venta cambió después/);
    });
    await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES ($1)", [ARCHIVO.slice(0, 14)]);
    for (let vez = 0; vez < 2; vez++) {
      await revertir(db, REVERSA);
      assert.deepEqual(await foto(db), funcionesAntes);
    }
    assert.equal(await scalar("SELECT count(*)::int FROM supabase_migrations.schema_migrations"), 0);
    assert.deepEqual(await contesta(), antes);
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
