/** Los avisos de una venta por confirmar (20261227000300), en PGlite: sin red, cuentas ni llaves reales.
 *
 * A quién se le recuerda que falta confirmar y a quiénes se les dice que la venta venció: cuándo, una sola vez, y a
 * quién no. Corre sobre las migraciones reales del chat, la venta y los pagos (scripts/pagos-sql/base.ts).
 *
 * PGlite tiene una sola conexión, así que aquí no se pueden correr dos tareas a la vez: de eso solo se mira que la
 * tarea tome sus filas con candado y se salte las que ya tiene otra.
 *
 *   pnpm exec tsx scripts/test-avisos-de-venta-por-confirmar-sql.ts */
import assert from "node:assert/strict";
import { confirmarAntesDe } from "../apps/web/lib/chat/plazo-de-confirmacion";
import { diaYHora } from "../apps/web/lib/citas/dia-y-hora";
import { partesEnPuebla } from "../apps/web/lib/comunidades/eventos/hora-puebla";
import { getNotificationHref } from "../apps/web/lib/notificaciones/destino";
import {
  A, B, C, E, actorDentro, cerrarVenta, chatEntre, cuentaPiloto, cuentaPruebas, db, fallarAlInsertar,
  migracionesPagos, migration, montarBase, nombreReversa, nuevaVenta, ordenDentro, pb, pr, rejects, reversa, scalar,
  servicioDentro, sinRastro, test, tramo,
} from "./pagos-sql/base";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261227000300_avisos_de_venta_por_confirmar.sql";

type Fila = Record<string, unknown>;
type Venta = NonNullable<Parameters<typeof nuevaVenta>[0]>;
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];

const ponerHoras = (venta: string, horas: number) =>
  db.query("UPDATE sale_confirmations SET created_at = now() - $2 * interval '1 hour' WHERE id = $1", [venta, horas]);

/** Una venta en el chat de las dos personas, registrada hace `horas`. Si no se dice otra cosa, B le vende a A y falta
 * que A confirme. */
async function ventaDeHace(horas: number, venta: Venta = {}): Promise<string> {
  const vendedor = await scalar("SELECT creador_id FROM products_services WHERE id = $1", [venta.producto ?? pr]);
  const id = await nuevaVenta({ ...venta, chat: await chatEntre(venta.comprador ?? A, vendedor) });
  await ponerHoras(id, horas);
  return id;
}

const avisar = (): Promise<number> => scalar("SELECT avisar_ventas_por_confirmar()");
/** Cierra las que pasaron su plazo, como la llama expire-confirmations. */
const cerrarVencidas = () => servicioDentro("SELECT expire_stale_confirmations()");

const campana = (venta: string) => filas(
  "SELECT user_id, tipo, titulo, mensaje, data FROM notifications WHERE data ->> 'sale_id' = $1 ORDER BY user_id, titulo", [venta]);
const enElChat = (venta: string) => filas(`SELECT chat_id, autor_id, message_type, texto, es_aviso_automatico FROM messages
  WHERE sale_confirmation_id = $1 AND message_type IN ('venta_por_vencer', 'venta_vencida') ORDER BY message_type`, [venta]);
/** Cuántos avisos tiene la venta: [campana, chat]. */
const cuantos = async (venta: string) => [(await campana(venta)).length, (await enElChat(venta)).length];
const sinLeer = async (chat: unknown) => (await filas(
  "SELECT no_leidos_comprador AS compra, no_leidos_vendedor AS vende FROM chats WHERE id = $1", [chat]))[0]!;

/** El plazo como lo dice la tarjeta de la venta en la web. */
async function plazo(venta: string): Promise<string> {
  const registrada: Date = await scalar("SELECT created_at FROM sale_confirmations WHERE id = $1", [venta]);
  const { fecha, hora } = partesEnPuebla(confirmarAntesDe(registrada.toISOString()));
  return diaYHora(fecha, hora);
}

/** La base de pagos y lo que ella no trae y estos avisos usan. */
async function preparar(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();
  await db.exec(await migration("20260320000014_notifications.sql"));
  await db.exec(tramo(await migration("20261215120000_activacion_panel_admin.sql"),
    "ALTER TABLE public.messages ADD COLUMN es_aviso_automatico", "-- El flujo de citas"));
  await db.exec(`
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    -- En Supabase service_role ya los tiene; aquí la tabla nace antes de los permisos por defecto.
    GRANT SELECT, UPDATE ON sale_confirmations TO service_role;`);
}

async function main(): Promise<void> {
  await preparar();
  const migracion = await migration(MIGRACION);
  const regreso = (await reversa(nombreReversa(MIGRACION))).replace(/^\s*(BEGIN|COMMIT);\s*$/gm, "");

  await test("al aplicarla, las que ya pasaron su plazo no reciben avisos atrasados; las demás siguen su camino", async () => {
    await sinRastro(async () => {
      const cerrada = await ventaDeHace(73);
      await cerrarVencidas();
      const sinCerrar = await ventaDeHace(72.5, { producto: pb });
      const mediaHora = await ventaDeHace(71.5, { comprador: C });
      const unDia = await ventaDeHace(50, { comprador: E });
      await db.exec(migracion);
      assert.equal(await avisar(), 1);
      await cerrarVencidas();
      assert.equal(await avisar(), 0);
      assert.deepEqual(await Promise.all([cerrada, sinCerrar, mediaHora, unDia].map(cuantos)), [[0, 0], [0, 0], [0, 0], [1, 1]]);

      // A la que le faltaba media hora no le llega un recordatorio con prisa, pero sí que venció.
      await ponerHoras(mediaHora, 72.1);
      await cerrarVencidas();
      assert.equal(await avisar(), 1);
      assert.deepEqual((await enElChat(mediaHora)).map((m) => m.message_type), ["venta_vencida"]);
    });
  });

  await db.exec(`BEGIN; ${migracion} COMMIT;`);

  await test("el recordatorio es para quien falta por confirmar, la registre quien la registre", async () => {
    for (const [inicia, falta, resto] of [
      [B, A, "Confírmala en el chat si ya recibiste lo acordado."],
      [A, B, "Confírmala en el chat si ya entregaste."],
    ] as const) {
      await sinRastro(async () => {
        const venta = await ventaDeHace(50, { iniciador: inicia });
        const chat = await scalar("SELECT chat_id FROM sale_confirmations WHERE id = $1", [venta]);
        await db.query("UPDATE chats SET no_leidos_comprador = 0, no_leidos_vendedor = 0 WHERE id = $1", [chat]);
        const vence = await plazo(venta);
        assert.equal(await avisar(), 1);

        const [aviso, ...otros] = await campana(venta);
        assert.deepEqual(otros, []);
        assert.deepEqual(aviso, {
          user_id: falta, tipo: "sale_confirmation", titulo: "Falta tu confirmación",
          mensaje: `La venta de "Chamarra" vence el ${vence}. ${resto}`,
          data: { sale_id: venta, product_id: pr, chat_id: chat },
        });
        assert.equal(getNotificationHref("sale_confirmation", aviso!.data as Fila), `/chat/${chat}`);
        // El mensaje suena a quien no es su autor: va a nombre de quien ya confirmó.
        assert.deepEqual(await enElChat(venta), [{
          chat_id: chat, autor_id: inicia, message_type: "venta_por_vencer",
          texto: `Falta confirmar la venta de "Chamarra". Vence el ${vence}.`, es_aviso_automatico: true,
        }]);
        assert.deepEqual(await sinLeer(chat), falta === A ? { compra: 1, vende: 0 } : { compra: 0, vende: 1 });
      });
    }
  });

  await test("sale uno por venta aunque la tarea corra otra vez, y no toma las que otra tarea tiene", async () => {
    await sinRastro(async () => {
      const venta = await ventaDeHace(50);
      assert.deepEqual([await avisar(), await avisar(), await avisar()], [1, 0, 0]);
      await ponerHoras(venta, 70);
      assert.equal(await avisar(), 0);
      assert.deepEqual(await cuantos(venta), [1, 1]);
    });
    assert.match(await scalar("SELECT prosrc FROM pg_proc WHERE oid = 'avisar_ventas_por_confirmar()'::regprocedure"),
      /FOR UPDATE OF c, s SKIP LOCKED/);
  });

  await test("recuerda un día antes de vencer, y ya no cuando falta una hora o menos", async () => {
    for (const [horas, sale] of [[24, 0], [47.9, 0], [48, 1], [60, 1], [70.9, 1], [71, 0], [71.9, 0], [72, 0]] as const) {
      await sinRastro(async () => {
        await ventaDeHace(horas);
        assert.equal(await avisar(), sale, `a las ${horas} horas`);
      });
    }
  });

  await test("la hora es la de Puebla y se escribe como en la tarjeta, a cualquier hora del día", async () => {
    await sinRastro(async () => {
      const horas = new Set<string>();
      for (let hace = 48; hace < 71; hace++) {
        const venta = await ventaDeHace(hace);
        const vence = await plazo(venta);
        horas.add(vence.replace(/^.* a las (\d+):\d+/, "$1"));
        assert.equal(await avisar(), 1);
        assert.ok(String((await campana(venta))[0]!.mensaje).includes(`vence el ${vence}.`), `${vence}: ${(await campana(venta))[0]!.mensaje}`);
        await cerrarVenta(venta);
      }
      assert.equal(horas.size, 23);
    });
  });

  await test("al vencer se enteran las dos personas, una vez, y las dos llegan al chat para volver a pedirla", async () => {
    for (const [inicia, falta] of [[B, A], [A, B]] as const) {
      await sinRastro(async () => {
        const venta = await ventaDeHace(73, { iniciador: inicia });
        const chat = await scalar("SELECT chat_id FROM sale_confirmations WHERE id = $1", [venta]);
        assert.equal(await avisar(), 0, "mientras no se cierre, la tarjeta deja confirmarla");
        await cerrarVencidas();
        await db.query("UPDATE chats SET no_leidos_comprador = 0, no_leidos_vendedor = 0 WHERE id = $1", [chat]);
        assert.deepEqual([await avisar(), await avisar()], [1, 0]);

        const avisos = await campana(venta);
        assert.deepEqual(avisos, [A, B].map((user_id) => ({
          user_id, tipo: "sale_confirmation", titulo: "Venta vencida",
          mensaje: 'La venta de "Chamarra" venció sin confirmarse. Si el trato sigue en pie, vuelve a pedirla en el chat.',
          data: { sale_id: venta, product_id: pr, chat_id: chat },
        })));
        assert.equal(getNotificationHref("sale_confirmation", avisos[0]!.data as Fila), `/chat/${chat}`);
        // Le suena a quien estaba esperando.
        assert.deepEqual(await enElChat(venta), [{
          chat_id: chat, autor_id: falta, message_type: "venta_vencida",
          texto: 'La venta de "Chamarra" venció sin confirmarse. Si el trato sigue en pie, pueden volver a pedirla.',
          es_aviso_automatico: true,
        }]);
        assert.deepEqual(await sinLeer(chat), falta === A ? { compra: 0, vende: 1 } : { compra: 1, vende: 0 });
      });
    }
  });

  await test("quien recibió el recordatorio también se entera de que venció", async () => {
    await sinRastro(async () => {
      const venta = await ventaDeHace(50);
      assert.equal(await avisar(), 1);
      await ponerHoras(venta, 73);
      await cerrarVencidas();
      assert.equal(await avisar(), 1);
      assert.deepEqual((await enElChat(venta)).map((m) => m.message_type), ["venta_por_vencer", "venta_vencida"]);
      assert.deepEqual((await campana(venta)).map((a) => [a.user_id, a.titulo]),
        [[A, "Falta tu confirmación"], [A, "Venta vencida"], [B, "Venta vencida"]]);
    });
  });

  await test("si la tarea estuvo parada, lo que venció hace días ya no se avisa", async () => {
    await sinRastro(async () => {
      const [reciente, vieja] = [await ventaDeHace(6 * 24), await ventaDeHace(7 * 24, { comprador: C })];
      await cerrarVencidas();
      assert.equal(await avisar(), 1);
      assert.deepEqual([await cuantos(reciente), await cuantos(vieja)], [[2, 1], [0, 0]]);
    });
  });

  await test("una venta confirmada o cancelada no avisa nada", async () => {
    await sinRastro(async () => {
      const confirmada = await ventaDeHace(50);
      await actorDentro(A, "SELECT confirmar_venta($1)", [confirmada]);
      const cancelada = await ventaDeHace(50, { comprador: C });
      await cerrarVenta(cancelada);
      assert.equal(await avisar(), 0);
      for (const venta of [confirmada, cancelada]) await ponerHoras(venta, 73);
      await cerrarVencidas();
      assert.equal(await avisar(), 0);
    });
  });

  await test("una venta con Pago al recibir sigue los avisos de su pago, no estos", async () => {
    await sinRastro(async () => {
      const enCurso = await ventaDeHace(50);
      await ordenDentro(enCurso, "autorizada");
      const terminada = await ventaDeHace(50, { comprador: C });
      await ordenDentro(terminada, "cancelada");
      assert.equal(await avisar(), 0);
      await ponerHoras(terminada, 73);
      await cerrarVencidas();
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id = $1", [terminada]), "expired");
      assert.equal(await avisar(), 0);
    });
  });

  await test("con un bloqueo entre las dos personas no se escribe nada; si se quita a tiempo, sí", async () => {
    for (const [bloquea, bloqueada] of [[A, B], [B, A]]) {
      await sinRastro(async () => {
        await db.query("INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)", [bloquea, bloqueada]);
        const venta = await ventaDeHace(50);
        assert.equal(await avisar(), 0);
        await db.exec("SAVEPOINT bloqueadas; DELETE FROM user_blocks;");
        assert.equal(await avisar(), 1);
        await db.exec("ROLLBACK TO SAVEPOINT bloqueadas");
        await ponerHoras(venta, 73);
        await cerrarVencidas();
        assert.equal(await avisar(), 0);
        assert.deepEqual(await cuantos(venta), [0, 0]);
      });
    }
    await sinRastro(async () => {
      await db.query("INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2), ($2, $3)", [A, C, B]);
      await ventaDeHace(50);
      assert.equal(await avisar(), 1, "un bloqueo con otra persona no cuenta");
    });
  });

  await test("con una cuenta suspendida se avisa solo de lo que todavía se puede hacer", async () => {
    // Quien está suspendido puede confirmar un trato previo, pero no abrir otro. Y nadie abre el trato con esa cuenta.
    for (const [suspendida, recordatorio] of [[A, 1], [B, 0]] as const) {
      await sinRastro(async () => {
        await db.query("UPDATE profiles SET is_hidden = true WHERE id = $1", [suspendida]);
        const venta = await ventaDeHace(50);
        assert.equal(await avisar(), recordatorio);
        await ponerHoras(venta, 73);
        await cerrarVencidas();
        assert.equal(await avisar(), 0);
      });
    }
  });

  await test("si ya la volvieron a pedir, no se dice que venció", async () => {
    await sinRastro(async () => {
      await ventaDeHace(73);
      await cerrarVencidas();
      await ventaDeHace(1);
      assert.equal(await avisar(), 0);
    });
    await sinRastro(async () => {
      const vencida = await ventaDeHace(73);
      await cerrarVencidas();
      await ventaDeHace(1, { producto: pb });
      assert.equal(await avisar(), 1, "otra publicación es otro trato");
      assert.deepEqual(await cuantos(vencida), [2, 1]);
    });
  });

  await test("una venta sin chat no avisa: no hay dónde confirmarla", async () => {
    await sinRastro(async () => {
      const [porVencer, vencida] = [await nuevaVenta(), await nuevaVenta()];
      await ponerHoras(porVencer, 50);
      await ponerHoras(vencida, 73);
      await cerrarVencidas();
      assert.equal(await avisar(), 0);
    });
  });

  await test("un aviso que falla no calla a los demás, no queda a medias y se reintenta", async () => {
    await sinRastro(async () => {
      const [falla, buena] = [await ventaDeHace(60), await ventaDeHace(50, { comprador: C })];
      await fallarAlInsertar("messages", `NEW.sale_confirmation_id = '${falla}'`);
      assert.equal(await avisar(), 1);
      assert.deepEqual([await cuantos(falla), await cuantos(buena)], [[0, 0], [1, 1]]);
      await db.exec("DROP TRIGGER falla_de_prueba ON messages");
      assert.equal(await avisar(), 1);
      assert.deepEqual([await cuantos(falla), await cuantos(buena)], [[1, 1], [1, 1]]);
    });
  });

  await test("avisar no cambia la venta ni la confianza, y después se confirma como siempre", async () => {
    await sinRastro(async () => {
      const venta = await ventaDeHace(50);
      const estado = () => filas(`SELECT s.status, s.buyer_confirmed, s.seller_confirmed, s.precio_acordado, s.terms_snapshot,
          c.trust_points AS compra, v.trust_points AS vende
        FROM sale_confirmations s JOIN profiles c ON c.id = s.buyer_id JOIN profiles v ON v.id = s.seller_id WHERE s.id = $1`, [venta]);
      const antes = await estado();
      assert.equal(await avisar(), 1);
      assert.deepEqual(await estado(), antes);
      const confirmada = await actorDentro(A, "SELECT confirmar_venta($1)", [venta]);
      assert.equal(confirmada.success, true);
      assert.equal((await estado())[0]!.status, "completed");
    });
  });

  await test("nadie la corre desde la app, ni escribe las marcas o los avisos a mano", async () => {
    for (const rol of ["anon", "authenticated", "service_role"])
      assert.equal(await scalar("SELECT has_function_privilege($1, 'public.avisar_ventas_por_confirmar()', 'EXECUTE')", [rol]), false, rol);
    await sinRastro(async () => {
      const venta = await ventaDeHace(50);
      const chat = await chatEntre(A, B);
      const intentos: [string, unknown[]][] = [
        ["SELECT avisar_ventas_por_confirmar()", []],
        ["UPDATE sale_confirmations SET aviso_por_vencer_at = now() WHERE id = $1", [venta]],
        ["UPDATE sale_confirmations SET aviso_vencida_at = now() WHERE id = $1", [venta]],
        ["INSERT INTO messages (chat_id, autor_id, texto, message_type) VALUES ($1, $2, 'Venció', 'venta_vencida')", [chat, A]],
      ];
      for (const [sql, params] of intentos) await rejects(() => actorDentro(A, sql, params), "42501");
      assert.equal(await avisar(), 1);
    });
  });

  await test("corre cada 15 minutos, de 8 de la mañana a casi las 10 de la noche en Puebla", async () => {
    const [tarea, ...otras] = await filas("SELECT schedule, command FROM cron.job WHERE jobname = 'ventas-por-confirmar'");
    assert.deepEqual(otras, []);
    assert.equal(tarea!.command, "SELECT public.avisar_ventas_por_confirmar()");
    const [minuto, horas, ...resto] = String(tarea!.schedule).split(" ");
    assert.deepEqual([minuto, resto], ["*/15", ["*", "*", "*"]]);
    // pg_cron cuenta en UTC.
    const enPuebla = horas!.split(",").flatMap((tramoDeHoras) => {
      const [desde, hasta] = tramoDeHoras.split("-").map(Number);
      return Array.from({ length: hasta! - desde! + 1 }, (_, i) => partesEnPuebla(`2026-07-01T${String(desde! + i).padStart(2, "0")}:00:00Z`).hora);
    });
    assert.deepEqual(enPuebla.sort(), Array.from({ length: 14 }, (_, i) => `${String(i + 8).padStart(2, "0")}:00`));
  });

  await test("aplicarla otra vez no repite avisos ni calla los que faltan", async () => {
    await sinRastro(async () => {
      const avisada = await ventaDeHace(50);
      assert.equal(await avisar(), 1);
      const vencida = await ventaDeHace(73, { comprador: C });
      await cerrarVencidas();
      await db.exec(migracion);
      assert.equal(await scalar("SELECT count(*)::int FROM cron.job WHERE jobname = 'ventas-por-confirmar'"), 1);
      assert.equal(await avisar(), 1);
      assert.deepEqual([await cuantos(avisada), await cuantos(vencida)], [[1, 1], [2, 1]]);
    });
  });

  await test("si los acentos llegan estropeados, se detiene sin dejar nada", async () => {
    await sinRastro(async () => {
      await db.exec(regreso);
      await db.exec("SAVEPOINT intento");
      await assert.rejects(db.exec(migracion.replaceAll("ó", "Ã³")), /acentos/);
      await db.exec("ROLLBACK TO SAVEPOINT intento");
      assert.equal(await scalar("SELECT to_regprocedure('public.avisar_ventas_por_confirmar()')"), null);
    });
  });

  await test("se detiene si un aviso al teléfono corre con cualquier cambio de la venta: marcarla lo haría sonar", async () => {
    const aplicarCon = (cuando: string) => sinRastro(async () => {
      await ventaDeHace(100);
      await db.exec(regreso);
      await db.exec(`
        CREATE FUNCTION public.aviso_de_prueba() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM net.http_post(); RETURN NEW; END $f$;
        CREATE TRIGGER aviso_de_prueba AFTER ${cuando} ON public.sale_confirmations FOR EACH ROW EXECUTE FUNCTION public.aviso_de_prueba();`);
      await db.exec(migracion);
    });
    // Si alguno de estos dos corriera al marcar, la prueba tronaría: aquí no hay net.http_post.
    await aplicarCon("INSERT");
    await aplicarCon("INSERT OR UPDATE OF status");
    await assert.rejects(aplicarCon("INSERT OR UPDATE"), /corre con cualquier cambio de la venta/);
  });

  await test("el regreso quita la tarea y la función; las marcas se quedan y las ventas siguen venciendo", async () => {
    const queda = async () => [
      await scalar("SELECT count(*)::int FROM cron.job WHERE jobname = 'ventas-por-confirmar'"),
      await scalar("SELECT to_regprocedure('public.avisar_ventas_por_confirmar()')::text"),
      await scalar("SELECT count(*)::int FROM supabase_migrations.schema_migrations"),
    ];
    await sinRastro(async () => {
      await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227000300')");
      const venta = await ventaDeHace(50);
      assert.equal(await avisar(), 1);
      assert.deepEqual(await queda(), [1, "avisar_ventas_por_confirmar()", 1]);
      await db.exec(regreso);
      assert.deepEqual(await queda(), [0, null, 0]);
      assert.deepEqual(await cuantos(venta), [1, 1], "lo que ya se avisó se queda");
      assert.ok(await scalar("SELECT aviso_por_vencer_at FROM sale_confirmations WHERE id = $1", [venta]));
      await ponerHoras(venta, 73);
      await cerrarVencidas();
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id = $1", [venta]), "expired");
    });
  });

  await test("al volver a aplicarla tras el regreso, nadie recibe otra vez lo mismo ni un aviso atrasado", async () => {
    await sinRastro(async () => {
      const vencioAntes = await ventaDeHace(100, { producto: pb });
      await cerrarVencidas();
      assert.equal(await avisar(), 1);
      // La prueba corre en una sola transacción, donde now() no avanza: se le pone otra fecha para ver que se respeta.
      const fecha = () => scalar("SELECT aviso_vencida_at::date::text FROM sale_confirmations WHERE id = $1", [vencioAntes]);
      await db.query("UPDATE sale_confirmations SET aviso_vencida_at = '2026-01-02' WHERE id = $1", [vencioAntes]);

      const recordada = await ventaDeHace(50);
      const venceEnMedio = await ventaDeHace(60, { comprador: C });
      const llegaEnMedio = await ventaDeHace(30, { comprador: E });
      assert.equal(await avisar(), 2);
      await db.exec(regreso);
      await ponerHoras(venceEnMedio, 73);
      await cerrarVencidas();
      await ponerHoras(llegaEnMedio, 50);
      await db.exec(migracion);
      assert.equal(await avisar(), 1);
      assert.deepEqual(await Promise.all([vencioAntes, recordada, venceEnMedio, llegaEnMedio].map(cuantos)), [[2, 1], [1, 1], [1, 1], [1, 1]]);
      assert.equal(await fecha(), "2026-01-02");
      // Y desde ahí, como siempre.
      await ponerHoras(recordada, 73);
      await cerrarVencidas();
      assert.equal(await avisar(), 1);
      assert.deepEqual((await enElChat(recordada)).map((m) => m.message_type), ["venta_por_vencer", "venta_vencida"]);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
