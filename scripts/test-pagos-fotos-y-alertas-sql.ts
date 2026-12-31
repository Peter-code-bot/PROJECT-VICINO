/** La foto de un reclamo y el aviso de cada alerta de pagos (20261231000500), en PGlite: sin red, cuentas ni llaves reales.
 *
 * Qué fotos del chat puede quitar quien las subió, con las reglas de almacenamiento de verdad; a quién le llega cada
 * alerta, qué dice, qué abre, y que un aviso que falla no detenga nada. Corre sobre las migraciones reales del chat, la
 * venta y los pagos (scripts/pagos-sql/base.ts).
 *
 *   pnpm exec tsx scripts/test-pagos-fotos-y-alertas-sql.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getNotificationHref, rutaDeAvisoDePago } from "../apps/web/lib/notificaciones/destino";
import { TEXTOS_DE_ALERTA } from "../apps/web/lib/pagos/alertas";
import { recortar } from "../supabase/functions/send-push/textos.ts";
import {
  A, B, C, D, E, NOMBRES, actorDentro, chat, cuentaPiloto, cuentaPruebas, db, en, fallarAlInsertar, migracionesPagos,
  migration, montarBase, nombreReversa, nuevaVenta, ordenDentro, quitarLoDeDespues, rejects, reversa, rolDentro, scalar,
  servicioDentro, sinRastro, test, tramo,
} from "./pagos-sql/base";
import { prepararT06 } from "./pagos-sql/t06-venta-y-chat";
import { prepararT07 } from "./pagos-sql/t07-cron";

const MIGRACION = "20261231000500_pagos_fotos_y_alertas.sql";
const NOTA = "revisado en la prueba";

type Fila = Record<string, unknown>;
const filas = async (sql: string, params: unknown[] = []): Promise<Fila[]> => (await db.query(sql, params)).rows as Fila[];

/** El almacenamiento como en Supabase: con RLS y las reglas de chat-media, tal como las dejaron sus migraciones. */
async function prepararFotos(): Promise<void> {
  await db.exec(`
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS
      $$ SELECT (string_to_array(name, '/'))[1 : cardinality(string_to_array(name, '/')) - 1] $$;
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT SELECT, INSERT, DELETE ON storage.objects TO authenticated;`);
  await db.exec(tramo(await migration("20260320000002_profiles.sql"), "CREATE OR REPLACE FUNCTION has_role(", "-- RLS"));
  await db.exec(tramo(await migration("20260826370000_fotos_en_chat_base.sql"),
    'CREATE POLICY "chat media: subir a un chat mio"', "-- Borrar: solo lo propio"));
  await db.exec(tramo(await migration("20260826420000_cerrar_lo_que_encontro_la_revision.sql"),
    'CREATE POLICY "chat media: borrar solo lo que aun no mande"', "-- ── 2."));
}

const foto = (quien: string): string => `${chat}/${quien}/${randomUUID()}.webp`;
async function subir(quien: string): Promise<string> {
  const ruta = foto(quien);
  await actorDentro(quien, "INSERT INTO storage.objects (bucket_id, name) VALUES ('chat-media', $1) RETURNING 1", [ruta]);
  return ruta;
}
/** Como la quita la web: sin error aunque no se pueda. Dice si de verdad se quitó. */
async function quitar(quien: string, ruta: string): Promise<boolean> {
  await actorDentro(quien, `WITH quitadas AS (DELETE FROM storage.objects WHERE bucket_id = 'chat-media' AND name = $1 RETURNING 1)
    SELECT count(*) FROM quitadas`, [ruta]);
  return scalar("SELECT NOT EXISTS (SELECT 1 FROM storage.objects WHERE name = $1)", [ruta]);
}
const reclamar = (orden: string, ...fotos: string[]): Promise<string> =>
  actorDentro(A, "SELECT abrir_reclamo_orden($1, 'danado', 'llego con la pantalla rota', $2::text[])", [orden, `{${fotos.join(",")}}`]);

const alertar = (tipo: string, orden: string | null = null, detalle: Fila = {}): Promise<boolean> =>
  scalar("SELECT pagos_alertar($1, $2, NULL, $3::jsonb)", [tipo, orden, JSON.stringify(detalle)]);
const avisos = () => filas("SELECT user_id, tipo, titulo, mensaje, data FROM notifications WHERE tipo = 'alerta_de_pago' ORDER BY user_id, titulo");
const avisados = async (): Promise<string> => (await avisos()).map(({ user_id }) => NOMBRES[String(user_id)]).join("");
const administra = (quien: string, rol = "admin") => db.query("INSERT INTO user_roles VALUES ($1, $2)", [quien, rol]);

/** El mismo tipo cuenta otra cosa según su detalle. */
const VARIANTES: readonly (readonly [tipo: string, detalle: Fila])[] = [
  ["contracargo", { estado: "ganado" }], ["contracargo", { estado: "perdido" }],
  ["inconsistencia", { motivo: "vencimiento_fallido" }], ["inconsistencia", { motivo: "sin_comparar" }],
  ["inconsistencia", { motivo: "cuenta_sin_acceso" }],
];
const EL_GENERAL = "Hay una alerta nueva de pagos";

async function main(): Promise<void> {
  await montarBase();
  await prepararFotos();
  await prepararT06();
  await prepararT07();
  for (const nombre of await migracionesPagos()) await db.exec(await migration(nombre));
  await cuentaPiloto();
  const texto = await migration(MIGRACION);

  await test("quien reclama no puede quitar la foto que envió; la que subió y no ha enviado, sí", async () => {
    await sinRastro(async () => {
      const orden = await ordenDentro(await nuevaVenta({ chat }), "cobrada");
      const [enviada, segunda, cambiada, sinEnviar] = [await subir(A), await subir(A), await subir(A), await subir(A)];
      assert.equal(await quitar(A, cambiada), true, "antes de enviar todavía se cambia de foto");
      const reclamo = await reclamar(orden, enviada, segunda);
      for (const ruta of [enviada, segunda]) assert.equal(await quitar(A, ruta), false);
      assert.equal(await quitar(A, sinEnviar), true);

      // Tampoco cuando ya se resolvió: con ella se decidió.
      await servicioDentro("SELECT resolver_reclamo_orden($1, $2, 'sin_efecto', $3, NULL)", [D, reclamo, NOTA]);
      assert.equal(await quitar(A, enviada), false);
      // Si se da de baja, el reclamo suelta sus fotos y se pueden borrar.
      await db.query("SELECT pagos_anonimizar_usuario($1)", [A]);
      assert.equal(await quitar(A, enviada), true);
    });
  });

  await test("la foto de un mensaje sigue sin poder quitarse, y nadie quita las de otra persona", async () => {
    await sinRastro(async () => {
      const [enMensaje, suelta] = [await subir(A), await subir(A)];
      await actorDentro(A, "INSERT INTO messages (chat_id, autor_id, texto, attachments) VALUES ($1, $2, 'asi llego', $3) RETURNING 1",
        [chat, A, JSON.stringify([{ path: enMensaje, tipo: "image" }])]);
      assert.equal(await quitar(A, enMensaje), false);
      for (const quien of [B, C, D]) assert.equal(await quitar(quien, suelta), false, NOMBRES[quien]);
      assert.equal(await quitar(A, suelta), true);
      const preguntar = "SELECT ruta_de_chat_referenciada($1)";
      assert.equal(await actorDentro(A, preguntar, [enMensaje]), true);
      await rejects(() => rolDentro("anon", { "request.jwt.claim.role": "anon" }, preguntar, [enMensaje]), "42501");
    });
  });

  await test("cada alerta nueva le llega una vez a cada persona administradora, y a nadie más", async () => {
    await sinRastro(async () => {
      await administra(E);
      await administra(E); // dos renglones de la misma persona no son dos avisos
      await administra(C, "moderator");
      const orden = await ordenDentro(await nuevaVenta({ chat }), "cobrada");
      await reclamar(orden);
      assert.equal(await avisados(), "DE");
      const alerta = await scalar("SELECT id FROM pagos_alertas WHERE orden_id = $1", [orden]);
      for (const { data } of await avisos()) {
        assert.deepEqual(data, { alerta_id: alerta });
        assert.equal(getNotificationHref("alerta_de_pago", data as Fila), "/admin/pagos");
      }

      // La misma, mientras siga abierta, no vuelve a sonar. Atendida, la siguiente ya es otra.
      assert.equal(await alertar("reclamo_abierto", orden), false);
      assert.equal(await avisados(), "DE");
      await servicioDentro("SELECT pagos_atender_alerta($1, $2, $3)", [D, alerta, NOTA]);
      assert.equal(await alertar("reclamo_abierto", orden), true);
      assert.equal(await avisados(), "DDEE");
      // Cada quien ve los suyos.
      assert.equal(await actorDentro(E, "SELECT count(*)::int FROM notifications WHERE tipo = 'alerta_de_pago'"), 2);
      assert.equal(await actorDentro(C, "SELECT count(*)::int FROM notifications WHERE tipo = 'alerta_de_pago'"), 0);
    });
  });

  await test("un movimiento que se reintenta suena una vez, aunque atiendan su alerta antes de que termine", async () => {
    const sinCobrar = JSON.stringify({ estado: "requiere_captura", capturable: 15000, capturado: 0, reembolsado: 0,
      tresDS: "authenticated", captureBefore: en(7 * 24), porVencimiento: false });
    // Diez intentos sin una respuesta clara, y uno que dice que sí sin que el pago lo refleje.
    for (const [tipo, previos, respuesta, pago] of [["operacion_atascada", 9, "desconocido", null], ["inconsistencia", 0, "ok", sinCobrar]] as const)
      await sinRastro(async () => {
        const cobro = async (): Promise<string> => scalar(
          "INSERT INTO pagos_operaciones (orden_id, tipo, monto, intentos) VALUES ($1, 'capturar', 15000, $2) RETURNING id",
          [await ordenDentro(await nuevaVenta(), "captura_pendiente"), previos]);
        const intentar = (cual: string) => servicioDentro("SELECT registrar_resultado_operacion($1, $2, $3::jsonb, 'red')", [cual, respuesta, pago]);
        const abiertas = () => filas("SELECT id FROM pagos_alertas WHERE tipo = $1 AND atendida_at IS NULL", [tipo]);
        const uno = await cobro();
        await intentar(uno);
        assert.equal(await avisados(), "D");
        await servicioDentro("SELECT pagos_atender_alerta($1, $2, $3)", [D, (await abiertas())[0]?.id, NOTA]);
        await intentar(uno);
        // Se vuelve a ver en la página, sin sonar. La de otra orden sí suena.
        assert.deepEqual([(await abiertas()).length, await avisados()], [1, "D"]);
        await intentar(await cobro());
        assert.deepEqual([(await abiertas()).length, await avisados()], [2, "DD"]);
        // Con la última atendida hace un día, también.
        await db.query("UPDATE pagos_alertas SET atendida_at = now() - interval '24 hours'");
        await intentar(uno);
        assert.equal(await avisados(), "DDD");
      });
    // Lo demás que se abre otra vez es algo nuevo: suena aunque la anterior se acabe de atender.
    await sinRastro(async () => {
      const orden = await ordenDentro(await nuevaVenta(), "cobrada");
      const casos: readonly (readonly [string, Fila])[] = [["fuera_de_banda", {}], ["fuera_de_banda", {}],
        ["inconsistencia", {}], ["inconsistencia", { motivo: "vencimiento_fallido" }]];
      for (const [n, [tipo, detalle]] of casos.entries()) {
        await alertar(tipo, orden, detalle);
        assert.equal(await avisados(), "D".repeat(n + 1));
        await db.query("UPDATE pagos_alertas SET atendida_at = now() WHERE atendida_at IS NULL");
      }
    });
  });

  await test("cada tipo dice qué pasó, cabe en el teléfono y no lleva datos de nadie", async () => {
    const titulos = new Set<unknown>();
    const casos: (readonly [string, Fila])[] = [...Object.keys(TEXTOS_DE_ALERTA).map((tipo) => [tipo, {}] as const), ...VARIANTES];
    for (const [tipo, detalle] of casos)
      await sinRastro(async () => {
        const orden = await ordenDentro(await nuevaVenta({ chat }), "cobrada");
        await alertar(tipo, orden, { ...detalle, reclamo_id: orden, nombre: "Comprador A" });
        const [aviso, otro] = await avisos();
        assert.ok(aviso && !otro, tipo);
        const [titulo, mensaje] = [String(aviso.titulo), String(aviso.mensaje)];
        titulos.add(titulo);
        assert.notEqual(titulo, EL_GENERAL, `${tipo} no tiene su texto en pagos_avisar_de_alerta`);
        assert.deepEqual([recortar(titulo, 50), recortar(mensaje, 178)], [titulo, mensaje], tipo);
        assert.match(mensaje, /\.$/, tipo);
        assert.doesNotMatch(`${titulo} ${mensaje}`, /_|[0-9a-f]{8}-|Comprador A|Vendedor B|@/, tipo);
        assert.deepEqual(Object.keys(aviso.data as Fila), ["alerta_id"], tipo);
      });
    assert.equal(titulos.size, casos.length, "dos alertas distintas dicen lo mismo");
    // Un tipo que todavía no conoce avisa igual.
    await sinRastro(async () => {
      await db.exec("ALTER TABLE pagos_alertas DROP CONSTRAINT pagos_alertas_tipo_check");
      await alertar("algo_nuevo");
      assert.deepEqual((await avisos()).map(({ titulo, mensaje }) => [titulo, mensaje]),
        [[EL_GENERAL, "Ábrela para ver qué pasó y qué hacer."]]);
    });
  });

  await test("suena una vez en el teléfono de cada persona y abre la página de pagos", async () => {
    await sinRastro(async () => {
      await db.query("SELECT vault.create_secret('de-mentira', 'service_role_key')");
      await administra(E);
      await alertar("trabajador_sin_latido");
      const llamadas = (await filas("SELECT body -> 'record' AS record FROM net.llamadas ORDER BY body -> 'record' ->> 'user_id'"))
        .map(({ record }) => record as Fila);
      const [aviso] = await avisos();
      assert.deepEqual(llamadas.map(({ id: _, ...record }) => record), [D, E].map((quien) =>
        ({ user_id: quien, tipo: "solicitud_oferta", titulo: aviso?.titulo, mensaje: aviso?.mensaje, data: {} })));
      for (const { id } of llamadas) assert.equal(rutaDeAvisoDePago(id), "/admin/pagos");
      assert.equal(new Set(llamadas.map(({ id }) => id)).size, 2);
      assert.equal(await alertar("trabajador_sin_latido"), false);
      assert.equal(await scalar("SELECT count(*)::int FROM net.llamadas"), 2);
    });
  });

  await test("si el aviso falla, la alerta y el pago siguen", async () => {
    // A nadie, o solo a una de las dos personas.
    for (const [cuando, llega] of [["NEW.tipo = 'alerta_de_pago'", ""], [`NEW.user_id = '${D}'`, "E"]] as const)
      await sinRastro(async () => {
        await administra(E);
        await fallarAlInsertar("notifications", cuando);
        const orden = await ordenDentro(await nuevaVenta({ chat }), "cobrada");
        await reclamar(orden);
        assert.equal(await scalar("SELECT estado FROM ordenes_pago WHERE id = $1", [orden]), "en_disputa");
        assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE orden_id = $1 AND tipo = 'reclamo_abierto'", [orden]), 1);
        assert.equal(await avisados(), llega);
      });
    // Sin poder leer quién administra, tampoco.
    await sinRastro(async () => {
      await db.exec("ALTER TABLE user_roles RENAME TO user_roles_de_prueba");
      assert.equal(await alertar("trabajador_sin_latido"), true);
      assert.equal(await avisados(), "");
    });
    // La alerta de un aviso que faltó también avisa, y si no puede se queda ahí: no abre otra.
    await sinRastro(async () => {
      await fallarAlInsertar("notifications", "true");
      const orden = await ordenDentro(await nuevaVenta({ chat }), "cobrada");
      await db.query("SELECT pagos_aviso_chat($1, 'pago_vencido')", [orden]);
      assert.deepEqual(await filas("SELECT tipo, detalle FROM pagos_alertas WHERE orden_id = $1", [orden]),
        [{ tipo: "aviso_fallido", detalle: { aviso: "pago_vencido", sqlstate: "P0001" } }]);
    });
  });

  await test("se puede repetir, pide antes la de los avisos y su reversa deja lo de antes", async () => {
    /** Sin la función no hay huella. */
    const huellas = () => Promise.all(["public.ruta_de_chat_referenciada(text)", "public.pagos_avisar_de_alerta()"]
      .map((funcion): Promise<string | undefined> => scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure($1)", [funcion])));
    const DE_LOS_AVISOS = "20261231000300_pagos_avisos_a_las_dos_partes.sql";
    await sinRastro(async () => {
      // 20261231000900 le agregó un texto al disparador: se quita antes, o el freno no reconoce el cuerpo.
      await quitarLoDeDespues(MIGRACION);
      const puestas = await huellas();
      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
      await rejects(() => servicioDentro("SELECT pagos_avisar_de_alerta()"), "42501");

      await db.exec(await reversa(nombreReversa(MIGRACION)));
      const [laDeAntes, delDisparador] = await huellas();
      assert.equal(delDisparador, undefined);
      await db.exec(tramo(await migration("20260826420000_cerrar_lo_que_encontro_la_revision.sql"),
        "CREATE OR REPLACE FUNCTION public.ruta_de_chat_referenciada(p_ruta text)", "DROP POLICY IF EXISTS"));
      assert.equal((await huellas())[0], laDeAntes);
      assert.equal(await alertar("trabajador_sin_latido"), true);
      assert.equal(await avisados(), "");

      await db.exec(texto);
      assert.deepEqual(await huellas(), puestas);
      await db.exec(`CREATE OR REPLACE FUNCTION public.ruta_de_chat_referenciada(p_ruta text) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT false $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.ruta_de_chat_referenciada\(text\) no es el revisado/);
    });
    await sinRastro(async () => {
      await quitarLoDeDespues(DE_LOS_AVISOS);
      await db.exec(await reversa(nombreReversa(DE_LOS_AVISOS)));
      await assert.rejects(() => db.exec(texto), /primero 20261231000300 \(falta pagos_avisar_a\)/);
    });
  });

  console.log(`\n${cuentaPruebas()} pruebas, todas bien`);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
