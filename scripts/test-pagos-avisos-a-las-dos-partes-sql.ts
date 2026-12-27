/** Los avisos de un pago a las dos personas (20261231000300), en PGlite: sin red, cuentas ni llaves reales.
 *
 * A quién le suena el mensaje del chat y a quién le llega el de la campana, que nadie reciba dos por lo mismo, qué dice
 * cada uno, hasta cuándo se puede contestar una disputa del banco y qué abre el aviso en el teléfono. Corre sobre las
 * migraciones reales del chat, la venta y los pagos (scripts/pagos-sql/base.ts).
 *
 *   pnpm exec tsx scripts/test-pagos-avisos-a-las-dos-partes-sql.ts */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { getNotificationHref, rutaDeAvisoDePago } from "../apps/web/lib/notificaciones/destino";
import { AVISOS_DE_LA_CAMPANA } from "../supabase/functions/send-push/avisos.ts";
import { recortar } from "../supabase/functions/send-push/textos.ts";
import {
  A, B, C, NOMBRES, actorDentro, chat, cuentaPiloto, cuentaPruebas, db, fallarAlInsertar, hace, migracionesPagos,
  migration, montarBase, nombreReversa, nuevaVenta, ordenDentro, quitarLoDeDespues, rejects, reversa, rolDentro, scalar,
  servicioDentro, sinRastro, test, tramo,
} from "./pagos-sql/base";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231000300_pagos_avisos_a_las_dos_partes.sql";

type Fila = Record<string, unknown>;
/** Lo que la base le pide a send-push. */
type Llamada = { url: string; body: Fila & { record: Fila }; headers: Fila; timeout_milliseconds: number };
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];
const avisar = (orden: string, aviso: string) => db.query("SELECT pagos_aviso_chat($1, $2)", [orden, aviso]);
const bloquear = (quien: string, aQuien: string) => db.query("INSERT INTO user_blocks VALUES ($1, $2)", [quien, aQuien]);

/** Una orden de A con B, cobrada y en su chat si no se dice otra cosa. */
async function unPago(estado = "cobrada", extra: Fila = {}, enSuChat = true): Promise<string> {
  return ordenDentro(await nuevaVenta({ chat: enSuChat ? chat : null, precio: 1250.5 }), estado, extra);
}

const enElChat = (orden: string, aviso: string) => filas(`SELECT m.texto,
    CASE m.autor_id WHEN c.comprador_id THEN c.vendedor_id ELSE c.comprador_id END AS para
  FROM messages m JOIN chats c ON c.id = m.chat_id JOIN ordenes_pago o ON o.sale_confirmation_id = m.sale_confirmation_id
  WHERE o.id = $1 AND m.message_type = $2 ORDER BY m.created_at`, [orden, aviso]);
const enLaCampana = (orden: string, aviso: string) => filas(`SELECT user_id AS para, titulo, mensaje, data FROM notifications
  WHERE tipo = 'aviso_de_pago' AND data ->> 'orden_id' = $1 AND data ->> 'aviso' = $2 ORDER BY user_id`, [orden, aviso]);

/** Con sus letras: a quién le suena el mensaje del chat, que es de la otra persona, y a quién le llegó el de la campana. */
async function enterados(orden: string, aviso: string): Promise<[chat: string, campana: string]> {
  const letras = (avisos: Fila[]) => avisos.map(({ para }) => NOMBRES[String(para)]).sort().join("");
  return [letras(await enElChat(orden, aviso)), letras(await enLaCampana(orden, aviso))];
}
const alertas = (orden: string) => filas("SELECT tipo, detalle FROM pagos_alertas WHERE orden_id = $1 ORDER BY creada_at", [orden]);

/** Cada aviso, si A compra y B vende: a quién por el chat, a quién por la campana, y a quién si no hay mensaje. */
const QUIEN: Readonly<Record<string, readonly [chat: string, campana: string, sinMensaje: string]>> = {
  pago_apartado: ["B", "", "B"],
  pago_cobrado: ["A", "B", "AB"],
  pago_cancelado_comprador: ["B", "", "B"],
  pago_cancelado_vendedor: ["A", "", "A"],
  pago_vencido: ["B", "A", "AB"],
  pago_cancelado: ["B", "A", "AB"],
  pago_reclamo: ["B", "", "B"],
  pago_reclamo_respondido: ["A", "", "A"],
  pago_contracargo_abierto: ["B", "A", "AB"],
  pago_contracargo: ["B", "A", "AB"],
  pago_en_revision: ["A", "B", "AB"],
  pago_resuelto: ["A", "B", "AB"],
};
const AVISOS = Object.keys(QUIEN);

/** La disputa que abre el banco de quien compra, como la manda el procesador. */
async function disputar(orden: string, limite: string | null, reembolsado = 0): Promise<void> {
  await servicioDentro("SELECT aplicar_evento_pago($1::jsonb)", [JSON.stringify({
    tipo: "contracargo.abierto", proveedor: "falso", cuentaExternaId: "acct_falso_B",
    pagoExternoId: await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id = $1", [orden]),
    pago: { estado: "capturado", capturable: 0, capturado: 125050, reembolsado, tresDS: "authenticated", captureBefore: null, porVencimiento: false },
    contracargo: { id: "dp_falso_1", monto: 125050, motivo: "fraudulent", estado: "abierto", fechaLimite: limite },
    cuenta: null,
  })]);
}

/** Lo que dice el aviso de una disputa abierta con esa fecha límite. */
async function diceLaDisputa(orden: string, limite: string | null): Promise<string> {
  await db.query(`INSERT INTO pagos_contracargos (orden_id, proveedor, contracargo_externo_id, monto, motivo, estado, fecha_limite)
    VALUES ($1, 'falso', 'dp_falso_1', 100, 'fraudulent', 'abierto', $2)
    ON CONFLICT (proveedor, contracargo_externo_id) DO UPDATE SET fecha_limite = EXCLUDED.fecha_limite`, [orden, limite]);
  await avisar(orden, "pago_contracargo_abierto");
  return String((await enElChat(orden, "pago_contracargo_abierto")).at(-1)?.texto);
}

const HASTA = "Pago al recibir: el banco del comprador abrió una disputa. El vendedor puede contestarla en su panel de Stripe hasta el ";
const MEXICO = ", hora de Ciudad de México.";
const conSuDia = new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long", timeZone: "America/Mexico_City" });

async function main(): Promise<void> {
  await montarBase();
  await prepararT06();
  await prepararT07();
  const migraciones = await migracionesPagos();
  for (const nombre of migraciones) await db.exec(await migration(nombre));
  await cuentaPiloto();
  const texto = await migration(MIGRACION);

  await test("a quien no le suena el mensaje del chat le llega a la campana, y a nadie las dos cosas", async () => {
    const cuerpo: string = await scalar("SELECT prosrc FROM pg_proc WHERE oid = 'public.pagos_aviso_chat(uuid, text)'::regprocedure");
    assert.deepEqual([...new Set([...cuerpo.matchAll(/'(pago_\w+)'/g)].map(([, aviso]) => aviso))].sort(), [...AVISOS].sort());
    for (const [aviso, [delChat, deLaCampana]] of Object.entries(QUIEN))
      await sinRastro(async () => {
        const orden = await unPago();
        await avisar(orden, aviso);
        assert.deepEqual(await enterados(orden, aviso), [delChat, deLaCampana], aviso);
        assert.deepEqual(await alertas(orden), [], aviso);
      });
  });

  await test("si se bloquearon, o la venta no tiene chat, no hay mensaje y a cada quien le llega el suyo", async () => {
    for (const [caso, preparar] of [
      ["quien compra bloqueó", () => bloquear(A, B)], ["quien vende bloqueó", () => bloquear(B, A)], ["sin chat", null],
    ] as const)
      for (const [aviso, [, , sinMensaje]] of Object.entries(QUIEN))
        await sinRastro(async () => {
          await preparar?.();
          const orden = await unPago("cobrada", {}, preparar !== null);
          await avisar(orden, aviso);
          assert.deepEqual(await enterados(orden, aviso), ["", sinMensaje], `${aviso}: ${caso}`);
          assert.deepEqual(await alertas(orden), [], `${aviso}: ${caso}`);
        });
  });

  await test("la campana dice lo mismo que el chat, de qué pago habla, y abre ese chat", async () => {
    for (const aviso of AVISOS) {
      let delChat = "";
      await sinRastro(async () => {
        const orden = await unPago();
        await avisar(orden, aviso);
        delChat = String((await enElChat(orden, aviso))[0]?.texto);
      });
      const dice = delChat.replace(/^Pago al recibir: (.)/, (_, letra: string) => letra.toUpperCase()).replace("este chat", "el chat");
      assert.notEqual(dice, delChat, aviso);
      await sinRastro(async () => {
        await bloquear(A, B);
        const orden = await unPago();
        await avisar(orden, aviso);
        for (const { titulo, mensaje, data } of await enLaCampana(orden, aviso)) {
          assert.deepEqual([titulo, mensaje], ["Pago al recibir de $1,250.50", dice], aviso);
          assert.deepEqual(data, { chat_id: chat, orden_id: orden, aviso });
          assert.equal(getNotificationHref("aviso_de_pago", data as Fila), `/chat/${chat}`);
        }
      });
    }
  });

  await test("lo que hace una de las dos, entre bloqueados, le llega a la otra sin nada de lo que escribió", async () => {
    await sinRastro(async () => {
      const [delComprador, delVendedor] = ["no era lo que se veia en la foto", "lo entregue en la mano y lo reviso"];
      const orden = await unPago();
      await bloquear(B, A);
      const reclamo = await actorDentro(A, "SELECT abrir_reclamo_orden($1, 'no_coincide', $2, '{}')", [orden, delComprador]);
      await actorDentro(B, "SELECT responder_reclamo_orden($1, $2)", [reclamo, delVendedor]);
      assert.deepEqual(await enterados(orden, "pago_reclamo"), ["", "B"]);
      assert.deepEqual(await enterados(orden, "pago_reclamo_respondido"), ["", "A"]);
      const escrito = JSON.stringify(await filas("SELECT titulo, mensaje, data FROM notifications WHERE tipo = 'aviso_de_pago'"));
      for (const suyo of [delComprador, delVendedor, "Comprador A", "Vendedor B", A, B]) assert.ok(!escrito.includes(suyo), suyo);
    });
    // Cancelar avisa a la otra persona, y a quien cancela no.
    for (const [quien, aviso, laOtra] of [[A, "pago_cancelado_comprador", "B"], [B, "pago_cancelado_vendedor", "A"]] as const)
      await sinRastro(async () => {
        const orden = await unPago("autorizada");
        await bloquear(A, B);
        await actorDentro(quien, "SELECT cancelar_orden($1, 'cambio_de_planes')", [orden]);
        assert.deepEqual(await enterados(orden, aviso), ["", laOtra]);
      });
  });

  await test("se acaba el plazo de entrega: se enteran las dos personas, una vez cada una", async () => {
    await sinRastro(async () => {
      const orden = await unPago("autorizada", { entregar_antes_de: hace(1) });
      await servicioDentro("SELECT vencer_ordenes()");
      assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id = $1", [orden]), "cancelada");
      assert.deepEqual(await enterados(orden, "pago_vencido"), ["B", "A"]);
    });
  });

  await test("quien acaba de teclear el código no recibe aviso de su cobro; si salió después, sí", async () => {
    for (const [teclearon, campana] of [["2 seconds", ""], ["2 minutes", "B"], [null, "B"]] as const)
      await sinRastro(async () => {
        const orden = await unPago();
        if (teclearon) await db.query(`INSERT INTO ordenes_codigo_entrega (orden_id, verificado_at, revelaciones)
          VALUES ($1, clock_timestamp() - $2::interval, 1)`, [orden, teclearon]);
        await avisar(orden, "pago_cobrado");
        assert.deepEqual(await enterados(orden, "pago_cobrado"), ["A", campana], String(teclearon));
      });
  });

  await test("apartado y cobrado se avisan una sola vez por venta, también sin mensaje", async () => {
    for (const aviso of ["pago_apartado", "pago_cobrado"])
      for (const bloqueo of ["antes", "en medio"] as const)
        await sinRastro(async () => {
          const orden = await unPago();
          if (bloqueo === "antes") await bloquear(A, B);
          await avisar(orden, aviso);
          const primera = await enterados(orden, aviso);
          if (bloqueo === "en medio") await bloquear(A, B);
          await avisar(orden, aviso);
          assert.deepEqual(await enterados(orden, aviso), primera, `${aviso}, bloqueo ${bloqueo}`);
          assert.notDeepEqual(primera, ["", ""], aviso);
        });
  });

  await test("la disputa del banco dice que lo es y hasta qué día y hora de México se contesta", async () => {
    await sinRastro(async () => {
      const orden = await unPago();
      // Un día de cada mes, y entre todos los siete días de la semana.
      const dias = Array.from({ length: 12 }, (_, mes) => new Date(Date.UTC(2099, mes, mes + 10, 18)));
      dias.push(new Date("2099-01-06T18:00:00Z"), new Date("2099-01-11T18:00:00Z"));
      const oidos = new Set<string>();
      for (const dia of dias) {
        const enPalabras = conSuDia.format(dia).replace(",", "");
        oidos.add(enPalabras.split(" ")[0]!);
        assert.ok((await diceLaDisputa(orden, dia.toISOString())).startsWith(`${HASTA}${enPalabras} a la`), enPalabras);
      }
      assert.equal(oidos.size, 7);
      // El día es el de México, no el del servidor.
      for (const [limite, cuando] of [
        ["2099-01-05T06:00:00Z", "lunes 5 de enero a las 12:00 a.m."], ["2099-01-05T07:05:00Z", "lunes 5 de enero a la 1:05 a.m."],
        ["2099-01-05T18:00:00Z", "lunes 5 de enero a las 12:00 p.m."], ["2099-01-05T19:00:00Z", "lunes 5 de enero a la 1:00 p.m."],
        ["2099-01-06T05:59:59Z", "lunes 5 de enero a las 11:59 p.m."], ["2099-01-06T06:00:00Z", "martes 6 de enero a las 12:00 a.m."],
      ] as const) assert.equal(await diceLaDisputa(orden, limite), `${HASTA}${cuando}${MEXICO}`);

      assert.equal(await diceLaDisputa(orden, null),
        "Pago al recibir: el banco del comprador abrió una disputa. El vendedor puede contestarla en su panel de Stripe.");
      assert.equal(await diceLaDisputa(orden, hace(1)),
        "Pago al recibir: el banco del comprador abrió una disputa. El plazo para contestarla ya terminó.");
      // Sin una disputa abierta no se habla de ninguna.
      await db.query("UPDATE pagos_contracargos SET estado = 'ganado'");
      await avisar(orden, "pago_contracargo_abierto");
      assert.equal((await enElChat(orden, "pago_contracargo_abierto")).at(-1)?.texto, "Pago al recibir: este pago está en revisión.");
    });
  });

  await test("en el teléfono caben el día y la hora de la disputa, y el monto del pago", async () => {
    await sinRastro(async () => {
      const orden = await unPago();
      // La fecha más larga que hay.
      const delChat = await diceLaDisputa(orden, "2099-09-30T18:45:00Z");
      const [aviso] = await enLaCampana(orden, "pago_contracargo_abierto");
      for (const dice of [delChat, String(aviso?.mensaje)])
        assert.ok(recortar(dice, 178).includes("hasta el miércoles 30 de septiembre a las 12:45 p.m."), dice);
      assert.equal(recortar(String(aviso?.titulo), 50), aviso?.titulo);
    });
  });

  await test("la disputa avisa una vez, también si el pago ya estaba en revisión o devuelto", async () => {
    const enRevision = async () => {
      const orden = await unPago();
      await actorDentro(A, "SELECT abrir_reclamo_orden($1, 'otro', 'sigo esperando una respuesta', '{}')", [orden]);
      return orden;
    };
    for (const [caso, preparar, reembolsado] of [
      ["cobrado", () => unPago(), 0], ["en revisión", enRevision, 0], ["devuelto", () => unPago("reembolsada"), 125050],
    ] as const)
      await sinRastro(async () => {
        const orden = await preparar();
        await disputar(orden, "2099-01-05T18:00:00Z", reembolsado);
        assert.deepEqual(await enterados(orden, "pago_contracargo_abierto"), ["B", "A"], caso);
        assert.equal((await enElChat(orden, "pago_contracargo_abierto"))[0]?.texto,
          `${HASTA}lunes 5 de enero a las 12:00 p.m.${MEXICO}`, caso);
        // El procesador repite sus avisos.
        await disputar(orden, "2099-01-05T18:00:00Z", reembolsado);
        assert.deepEqual(await enterados(orden, "pago_contracargo_abierto"), ["B", "A"], `${caso}, repetida`);
      });
    // Antes de cobrarse no se dice nada: lo dice al entrar en revisión.
    await sinRastro(async () => {
      const orden = await unPago("captura_pendiente");
      await db.query(`INSERT INTO pagos_contracargos (orden_id, proveedor, contracargo_externo_id, monto, estado)
        VALUES ($1, 'falso', 'dp_falso_1', 100, 'abierto')`, [orden]);
      assert.deepEqual(await enterados(orden, "pago_contracargo_abierto"), ["", ""]);
    });
  });

  await test("el de la campana suena en el teléfono una vez, con su texto, y abre el chat de la venta", async () => {
    // El disparador de la campana, como lo dejó la última migración que lo cambió.
    const carpeta = path.resolve(__dirname, "../supabase/migrations");
    const ponerlo = "CREATE OR REPLACE TRIGGER push_on_notification_pgnet";
    let disparador = "";
    for (const nombre of readdirSync(carpeta).sort()) {
      const sql = nombre.endsWith(".sql") ? await migration(nombre) : "";
      if (sql.includes(ponerlo)) disparador = tramo(sql, ponerlo, ";");
    }
    const funcion = tramo(await migration("20261222224103_avisos_de_la_campana_al_telefono.sql"),
      "CREATE OR REPLACE FUNCTION public.call_send_push_on_notification()", "-- Funcion interna de disparador");
    await sinRastro(async () => {
      await db.exec(`${funcion}${disparador};`);
      await db.query("SELECT vault.create_secret('de-mentira', 'service_role_key')");
      const orden = await unPago("expirada");
      await avisar(orden, "pago_vencido");
      const [aviso] = await enLaCampana(orden, "pago_vencido");
      const llamadas = await filas("SELECT url, body, headers, timeout_milliseconds FROM net.llamadas ORDER BY id");
      assert.equal(llamadas.length, 1);
      const { url, body, headers, timeout_milliseconds } = llamadas[0] as Llamada;
      assert.match(url, /^https:\/\/\w+\.supabase\.co\/functions\/v1\/send-push$/);
      assert.deepEqual([headers.Authorization, timeout_milliseconds], ["Bearer de-mentira", 30000]);
      const { id, ...record } = body.record;
      assert.deepEqual({ ...body, record }, { type: "INSERT", table: "notifications", schema: "public", old_record: null,
        record: { user_id: A, tipo: "solicitud_oferta", titulo: aviso?.titulo, mensaje: aviso?.mensaje, data: {} } });
      // Un tipo que send-push ya hace sonar, con el interruptor de las ventas, y un id que dice qué abrir.
      assert.equal(AVISOS_DE_LA_CAMPANA.get("solicitud_oferta")?.interruptor, "ventas");
      assert.equal(rutaDeAvisoDePago(id), `/chat/${chat}`);
      assert.ok(Buffer.byteLength(String(id)) <= 64, "iOS no acepta más de 64 bytes para agrupar avisos");

      // El siguiente no tapa al anterior.
      await avisar(orden, "pago_cancelado");
      const ids = (await filas("SELECT body -> 'record' ->> 'id' AS id FROM net.llamadas")).map((llamada) => llamada.id);
      assert.equal(new Set(ids).size, 2);
      const sinChat = await unPago("expirada", {}, false);
      await avisar(sinChat, "pago_vencido");
      const ultimo = await scalar("SELECT body -> 'record' ->> 'id' FROM net.llamadas ORDER BY id DESC LIMIT 1");
      assert.equal(rutaDeAvisoDePago(ultimo), "/chat");
    });
  });

  await test("si falla el mensaje queda la campana; si falla la campana, el mensaje; y un admin lo ve", async () => {
    for (const [tabla, [delChat, deLaCampana]] of [["messages", ["", "AB"]], ["notifications", ["B", ""]]] as const)
      await sinRastro(async () => {
        const orden = await unPago("autorizada", { entregar_antes_de: hace(1) });
        await fallarAlInsertar(tabla, tabla === "messages" ? "NEW.message_type = 'pago_vencido'" : "NEW.tipo = 'aviso_de_pago'");
        await servicioDentro("SELECT vencer_ordenes()");
        assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id = $1", [orden]), "cancelada", "el pago sigue su curso");
        assert.deepEqual(await enterados(orden, "pago_vencido"), [delChat, deLaCampana], tabla);
        assert.deepEqual(await alertas(orden), [{ tipo: "aviso_fallido", detalle: { aviso: "pago_vencido", sqlstate: "P0001" } }], tabla);
      });
    // El teléfono es aparte: sin llave no se llama, y si la llamada falla la fila de la campana se queda, sin alerta.
    for (const conLlave of [false, true])
      await sinRastro(async () => {
        if (conLlave) await db.query("SELECT vault.create_secret('de-mentira', 'service_role_key')");
        await db.exec(`CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
          headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE plpgsql AS
          $f$ BEGIN RAISE EXCEPTION 'sin red'; END $f$`);
        const orden = await unPago();
        await avisar(orden, "pago_vencido");
        assert.deepEqual([await enterados(orden, "pago_vencido"), await alertas(orden)], [["B", "A"], []]);
      });
    // Un aviso que no existe no se inventa un texto.
    await sinRastro(async () => {
      const orden = await unPago();
      await avisar(orden, "pago_otro");
      assert.deepEqual([await enterados(orden, "pago_otro"), await alertas(orden)],
        [["", ""], [{ tipo: "aviso_fallido", detalle: { aviso: "pago_otro", sqlstate: "PT422" } }]]);
    });
  });

  await test("cada quien ve los suyos, y nadie los escribe desde fuera", async () => {
    await sinRastro(async () => {
      const orden = await unPago();
      await avisar(orden, "pago_vencido");
      const cuantos = "SELECT count(*)::int FROM notifications WHERE tipo = 'aviso_de_pago'";
      for (const [quien, ve] of [[A, 1], [B, 0], [C, 0]] as const) assert.equal(await actorDentro(quien, cuantos), ve, NOMBRES[quien]);
      const escribir = "INSERT INTO notifications (user_id, tipo, titulo, mensaje) VALUES ($1, 'aviso_de_pago', 'x', 'x') RETURNING 1";
      for (const quien of [A, B]) await rejects(() => actorDentro(quien, escribir, [A]), "42501");
      for (const rol of ["anon", "authenticated", "service_role"] as const)
        for (const [llamar, params] of [
          ["SELECT pagos_aviso_chat($1, 'pago_vencido')", [orden]],
          ["SELECT pagos_avisar_a($1, 'aviso_de_pago', 'x', 'x', '{}', 'pago-chat:')", [A]],
          ["SELECT pagos_avisar_de_disputa()", []],
        ] as const) await rejects(() => rolDentro(rol, { "request.jwt.claim.role": rol }, llamar, [...params]), "42501");
    });
  });

  await test("se puede repetir, no se aplica sobre otro cuerpo y su reversa deja lo de antes", async () => {
    /** Sin la función no hay huella. */
    const huella = (funcion: string): Promise<string | undefined> =>
      scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure($1)", [funcion]);
    const deMias = () => Promise.all(["public.pagos_aviso_chat(uuid, text)", "public.pagos_avisar_a(uuid, text, text, text, jsonb, text)",
      "public.pagos_avisar_de_disputa()"].map(huella));
    const reponer = await reversa(nombreReversa(MIGRACION));
    await sinRastro(async () => {
      const puestas = await deMias();
      await db.exec(texto);
      assert.deepEqual(await deMias(), puestas);
      // La de las alertas usa pagos_avisar_a: va primero.
      await db.exec("SAVEPOINT antes");
      await assert.rejects(() => db.exec(reponer), /primero la reversa de 20261231000500/);
      await db.exec("ROLLBACK TO SAVEPOINT antes");

      await quitarLoDeDespues(MIGRACION);
      await db.exec(reponer);
      const [avisoDeAntes, ...nuevas] = await deMias();
      assert.deepEqual(nuevas, [undefined, undefined]);
      await db.exec(tramo(await migration("20261227000900_pagos_aviso_de_respuesta.sql"),
        "CREATE OR REPLACE FUNCTION public.pagos_aviso_chat", "CREATE OR REPLACE FUNCTION public.responder_reclamo_orden"));
      assert.equal((await deMias())[0], avisoDeAntes);
      const orden = await unPago();
      await avisar(orden, "pago_vencido");
      assert.deepEqual(await enterados(orden, "pago_vencido"), ["B", ""]);

      await db.exec(texto);
      assert.deepEqual(await deMias(), puestas);
      await db.exec(`CREATE OR REPLACE FUNCTION public.pagos_aviso_chat(p_orden_id uuid, p_tipo text) RETURNS void
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN NULL; END $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.pagos_aviso_chat\(uuid, text\) no es el revisado/);
    });
    // Con los acentos mal leídos tampoco: el cuerpo que quedaría no es el revisado.
    await sinRastro(async () => {
      const malLeido = texto.replaceAll("é", Buffer.from("é", "utf8").toString("latin1"));
      await assert.rejects(() => db.exec(malLeido), /no quedo como debe/);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
