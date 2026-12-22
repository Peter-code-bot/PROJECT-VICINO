// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222160000_reportes_comprobados: que lo reportado existe y es de
// otra persona, aunque quien reporta ya no lo vea; que los reportes de seguridad
// infantil se guardan siempre; cuantos correos salen, y que pasa con los reportes de
// un evento cuando se borra su hilo.
// El aviso a la autoridad esta en test-reportes-ritmo-y-aviso-sql.ts.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-reportes.ts). Cada comprobacion corre en una transaccion que se
// deshace, asi que no dependen unas de otras.
//
//   pnpm exec tsx scripts/test-reportes-comprobados-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bloquear, comoUsuario, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, crearMarcador, deshaciendo, estado, fichaDeFunciones, leerDelRepo, nuevaPublicacion, nuevaResena,
  nuevoEvento, nuevoMensaje, nuevoProducto, nuevoReporte, permisosYPoliticas, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { correos, crearBaseDeReportes, fallaAlCambiar } from "./lib/pglite-reportes";
import { RECHAZOS_DE_REPORTE } from "../apps/web/lib/moderation/rechazos-de-reporte";

const NOMBRE = "20261222160000_reportes_comprobados";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

const NUEVA = "vicino_guard.reporte_con_contenido()";
const CAMBIAN = [
  "public.notify_report_created()",
  "vicino_guard.hilo_pasa_sus_reportes()",
  "vicino_guard.reporte_con_ritmo()",
];

/** Las que van antes; la ultima es la que esta exige. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

// Lo que manda /api/reports, con la sesion de la persona.
const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason)
  values ($1, $2::public.report_target_type, $3, $4::public.report_reason)`;
const COMENTAR = `insert into public.reports (reporter_id, target_type, target_id, reason, description)
  values ($1, 'listing', $2, 'other', $3)`;
const BORRAR_HILO = "select public.eliminar_publicacion_comunidad($1)";
const POLITICA = "politica reports.users_can_create_reports INSERT";
const DEMASIADOS = /demasiados reportes/i;
const POR_HORA = 10;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const vende = await nuevoPerfil(db);
    const ana = await nuevoPerfil(db);
    const beto = await nuevoPerfil(db);
    const caro = await nuevoPerfil(db);
    const dani = await nuevoPerfil(db);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    /** Reporta un anuncio, por omision uno nuevo de otra persona. Devuelve cual. */
    const reportar = async (quien: string, motivo = "spam", producto?: string) => {
      const id = producto ?? (await nuevoProducto(db, vende));
      await comoUsuario(db, quien, () => db.query(REPORTAR, [quien, "listing", id, motivo]));
      return id;
    };
    const varios = async (cuantas: number, quien: string, motivo = "spam") => {
      for (let i = 0; i < cuantas; i++) await reportar(quien, motivo);
    };
    const noCabe = async (quien: string) => {
      const id = await nuevoProducto(db, vende);
      await comoUsuario(db, quien, () => rechaza(db, REPORTAR, [quien, "listing", id, "spam"], "PT429", DEMASIADOS));
    };
    /** Un solo insert con varias filas, cada una sobre un anuncio distinto. */
    const envio = async (cuantas: number, motivo: string) => {
      const filas: string[] = [];
      for (let i = 0; i < cuantas; i++) filas.push(`($1, 'listing', '${await nuevoProducto(db, vende)}', '${motivo}')`);
      return `insert into public.reports (reporter_id, target_type, target_id, reason) values ${filas.join(", ")}`;
    };
    const contar = async (tabla: "reports" | "critical_reports") =>
      (await db.query<{ n: number }>(`select count(*)::int as n from public.${tabla}`)).rows[0]?.n;
    const envejecer = (quien: string, minutos: number) =>
      db.query("update public.reports set created_at = now() - make_interval(mins => $2) where reporter_id = $1", [quien, minutos]);
    const llaveTomada = async (quien: string) => (await db.query(
      `select 1 from pg_locks where locktype = 'advisory' and granted
          and ((classid::bigint << 32) | objid::bigint) = hashtextextended('reports:ritmo:' || $1::text, 0)`, [quien],
    )).rows.length === 1;
    const limiteDeTexto = async () => (await db.query<{ regla: string }>(
      `select pg_get_constraintdef(oid) as regla from pg_constraint
        where conrelid = 'public.reports'::regclass and conname = 'reports_description_max'`)).rows.map((f) => f.regla);

    for (const previa of PREVIAS.slice(0, -1)) await aplicar(db, previa);
    await check("se niega si falta la que va antes", async () => {
      const sinElla = await estado(db);
      await assert.rejects(aplicar(db, MIGRACION), /falta aplicar 20261221220500/);
      assert.deepEqual(await estado(db), sinElla);
    });
    await aplicar(db, PREVIAS.at(-1) ?? "");
    const antes = await estado(db);

    await check("si una funcion que cambia no es la conocida, se niega y no deja nada a medias", async () => {
      for (const firma of CAMBIAN) {
        const { rows } = await db.query<{ definicion: string }>("select pg_get_functiondef($1::regprocedure) as definicion", [firma]);
        const definicion = rows[0]?.definicion ?? "";
        await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
        const cambiada = await estado(db);
        await assert.rejects(aplicar(db, MIGRACION), /no es la conocida/, firma);
        assert.deepEqual(await estado(db), cambiada);
        await db.exec(definicion);
      }
      assert.deepEqual(await estado(db), antes);
      assert.deepEqual(await limiteDeTexto(), []);
    });

    await check("si la politica que cambia no es la conocida, tambien se niega", () => deshaciendo(db, async () => {
      await db.exec('alter policy "users_can_create_reports" on public.reports with check (false)');
      await assert.rejects(db.exec(await leerDelRepo(MIGRACION)), /users_can_create_reports no es la conocida/);
    }));

    await check("la migracion se aplica y se puede repetir", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    // -----------------------------------------------------------------------
    // Que se puede reportar
    // -----------------------------------------------------------------------
    await prueba("se reporta lo que existe y es de otra persona, sea lo que sea", async () => {
      const deAna = await nuevaComunidad(db, ana);
      const deBeto = await nuevaComunidad(db, beto);
      await nuevoMiembro(db, deBeto, ana);
      // [tipo, propio de ana, de beto]
      const casos: Array<[string, string, string]> = [
        ["listing", await nuevoProducto(db, ana), await nuevoProducto(db, beto)],
        ["user", ana, beto],
        // La que recibio si la puede reportar.
        ["review", await nuevaResena(db, ana, beto), await nuevaResena(db, beto, ana)],
        ["message", (await nuevoMensaje(db, ana, beto)).id, (await nuevoMensaje(db, beto, ana)).id],
        ["community_post", await nuevaPublicacion(db, deAna, ana), await nuevaPublicacion(db, deBeto, beto)],
        ["community_event", (await nuevoEvento(db, ana, deAna)).id, (await nuevoEvento(db, beto, deBeto)).id],
      ];
      await comoUsuario(db, ana, async () => {
        for (const [tipo, propio, ajeno] of casos) {
          for (const motivo of ["spam", "child_safety"]) {
            await rechaza(db, REPORTAR, [ana, tipo, propio, motivo], "PT403", /tu propio contenido/);
            await rechaza(db, REPORTAR, [ana, tipo, randomUUID(), motivo], "PT404", /no existe o fue eliminado/);
          }
          await db.query(REPORTAR, [ana, tipo, ajeno, "spam"]);
        }
      });
      assert.equal(await contar("reports"), casos.length);
    });

    await prueba("tambien se reporta lo que ya no se ve: por un bloqueo, por estar oculto o por haber salido", async () => {
      const mensaje = await nuevoMensaje(db, beto, ana);
      const deCaro = await nuevoMensaje(db, caro, ana);
      const conBloqueo = await nuevoEvento(db, beto, await nuevaComunidad(db, beto));
      const oculto = await nuevoEvento(db, caro, await nuevaComunidad(db, caro));
      const privada = await nuevaComunidad(db, dani, { privada: true });
      await nuevoMiembro(db, privada, ana);
      const deDentro = await nuevoEvento(db, dani, privada);

      await bloquear(db, ana, beto);
      await db.query("update public.messages set is_hidden = true where id = $1", [deCaro.id]);
      await db.query("update public.community_events set oculto_por_moderacion = true where id = $1", [oculto.id]);
      await db.query("update public.community_members set left_at = now() where community_id = $1 and user_id = $2", [privada, ana]);

      const casos: Array<[string, string]> = [
        ["user", beto],
        ["listing", await nuevoProducto(db, beto)],
        ["message", mensaje.id],
        ["message", deCaro.id],
        ["community_event", conBloqueo.id],
        ["community_event", oculto.id],
        ["community_event", deDentro.id],
        ["community_post", deDentro.hilo],
      ];
      await comoUsuario(db, ana, async () => {
        for (const [tipo, id] of casos) await db.query(REPORTAR, [ana, tipo, id, "child_safety"]);
      });
      assert.equal(await contar("critical_reports"), casos.length);
    });

    await prueba("un mensaje lo reporta quien esta en esa conversacion; a los demas se les contesta que no existe", async () => {
      const ajeno = await nuevoMensaje(db, beto, caro);
      await comoUsuario(db, ana, async () => {
        for (const id of [ajeno.id, randomUUID()]) {
          await rechaza(db, REPORTAR, [ana, "message", id, "spam"], "PT404", /no existe o fue eliminado/);
        }
      });
      await comoUsuario(db, caro, () => db.query(REPORTAR, [caro, "message", ajeno.id, "spam"]));
    });

    // PGlite tiene una sola conexion y no puede borrar a la vez. Lo que hace esperar al que
    // borra es el candado sobre la fila, que se ve en su xmax.
    const tieneCandado = async (tabla: string, id: string) => (await db.query<{ si: boolean }>(
      `select xmax::text = pg_current_xact_id()::text as si from public.${tabla} where id = $1`, [id])).rows[0]?.si;

    await prueba("mientras se guarda un reporte, lo reportado no se puede borrar", async () => {
      const persona = await nuevoPerfil(db);
      const comunidad = await nuevaComunidad(db, beto);
      const casos: Array<[string, string, string]> = [
        ["listing", "products_services", await nuevoProducto(db, vende)],
        ["user", "profiles", persona],
        ["review", "reviews", await nuevaResena(db, vende, beto)],
        ["message", "messages", (await nuevoMensaje(db, beto, ana)).id],
        ["community_post", "community_posts", await nuevaPublicacion(db, comunidad, beto)],
      ];
      for (const [tipo, tabla, id] of casos) {
        assert.equal(await tieneCandado(tabla, id), false, tipo);
        await comoUsuario(db, ana, () => db.query(REPORTAR, [ana, tipo, id, "spam"]));
        assert.equal(await tieneCandado(tabla, id), true, tipo);
      }
    });

    await prueba("reportar un evento no toma su fila: quien lo edita la pide despues de la llave de mando", async () => {
      const evento = await nuevoEvento(db, beto, await nuevaComunidad(db, beto));
      await comoUsuario(db, ana, () => db.query(REPORTAR, [ana, "community_event", evento.id, "spam"]));
      assert.equal(await tieneCandado("community_events", evento.id), false);
    });

    await prueba("la app reconoce cada texto con el que la base rechaza un reporte", async () => {
      const propio = await nuevoProducto(db, ana);
      const ajenos = await Promise.all(Array.from({ length: POR_HORA + 1 }, () => nuevoProducto(db, vende)));
      await comoUsuario(db, ana, async () => {
        for (const id of ajenos.slice(0, POR_HORA)) await db.query(REPORTAR, [ana, "listing", id, "spam"]);
        await db.query(REPORTAR, [ana, "listing", ajenos[POR_HORA], "child_safety"]);
        for (const [codigo, id, motivo] of [
          ["PT403", propio, "child_safety"], ["PT404", randomUUID(), "child_safety"],
          ["23505", ajenos[0], "child_safety"], ["PT429", ajenos[POR_HORA], "spam"],
        ] as Array<[string, string, string]>) {
          const rechazo = RECHAZOS_DE_REPORTE[codigo];
          assert.ok(rechazo, codigo);
          await rechaza(db, REPORTAR, [ana, "listing", id, motivo], codigo, rechazo.enLaBase);
        }
      });
    });

    await prueba("el comentario cabe en 500 caracteres, como en la app", async () => {
      const [uno, otro] = [await nuevoProducto(db, vende), await nuevoProducto(db, vende)];
      await comoUsuario(db, ana, async () => {
        await db.query(COMENTAR, [ana, uno, "ñ".repeat(500)]);
        await rechaza(db, COMENTAR, [ana, otro, "ñ".repeat(501)], "23514", /reports_description_max/);
      });
      assert.equal(await contar("reports"), 1);
    });

    await prueba("a nombre de otra persona lo sigue rechazando la politica, sin tocar su llave", async () => {
      const producto = await nuevoProducto(db, vende);
      const deBeto = () => comoUsuario(db, ana, () =>
        rechaza(db, REPORTAR, [beto, "listing", producto, "spam"], "42501", /row-level security/));
      await deBeto();
      assert.equal(await llaveTomada(beto), false);
      for (let i = 0; i < POR_HORA; i++) await nuevoReporte(db, beto, "listing", randomUUID());
      await deBeto();
    });

    await prueba("repetir un reporte sigue diciendo que ya estaba", async () => {
      const producto = await reportar(ana);
      await comoUsuario(db, ana, () =>
        rechaza(db, REPORTAR, [ana, "listing", producto, "spam"], "23505", /duplicate key/));
    });

    // -----------------------------------------------------------------------
    // Cuantos por hora
    // -----------------------------------------------------------------------
    await prueba("una cuenta guarda 10 reportes por hora, y el siguiente responde 429", async () => {
      await varios(POR_HORA, ana);
      await noCabe(ana);
      await comoUsuario(db, ana, () => db.query("delete from public.reports where reporter_id = $1", [ana]));
      assert.equal(await contar("reports"), POR_HORA, "nadie borra sus reportes para volver a empezar");
      await reportar(beto);
      assert.equal(await contar("reports"), POR_HORA + 1, "el tope es de cada cuenta");
    });

    await prueba("cuenta la ultima hora, y tambien los que el equipo ya cerro", async () => {
      await varios(POR_HORA, ana);
      await db.query("update public.reports set status = 'dismissed' where reporter_id = $1", [ana]);
      await noCabe(ana);
      await envejecer(ana, 59);
      await noCabe(ana);
      await envejecer(ana, 61);
      await reportar(ana);
      assert.equal(await contar("reports"), POR_HORA + 1);
    });

    await prueba("uno de seguridad infantil se guarda siempre, y no gasta el cupo de los demas", async () => {
      await varios(POR_HORA, ana);
      await noCabe(ana);
      await varios(POR_HORA + 2, ana, "child_safety");
      assert.equal(await contar("critical_reports"), POR_HORA + 2, "todos llegan a la cola critica");

      await varios(POR_HORA + 2, beto, "child_safety");
      await varios(POR_HORA, beto);
      await noCabe(beto);
    });

    await prueba("un envio de varias filas cuenta cada una y entra entero o no entra", async () => {
      const [caben, sobran] = [await envio(POR_HORA, "spam"), await envio(POR_HORA + 1, "spam")];
      await comoUsuario(db, ana, () => rechaza(db, sobran, [ana], "PT429", DEMASIADOS));
      assert.equal(await contar("reports"), 0);
      await comoUsuario(db, ana, () => db.query(caben, [ana]));
      assert.equal(await contar("reports"), POR_HORA);
      await noCabe(ana);
    });

    await prueba("los reportes de una cuenta se cuentan uno detras de otro, tambien los de seguridad infantil", async () => {
      assert.equal(await llaveTomada(ana), false);
      await reportar(ana);
      assert.equal(await llaveTomada(ana), true, "la llave dura hasta el final de la transaccion");
      assert.equal(await llaveTomada(beto), false);
      await reportar(beto, "child_safety");
      assert.equal(await llaveTomada(beto), true);
      // PGlite tiene una sola conexion y no puede mandar dos a la vez. Lo que los
      // hace seguros es contar despues de tomar la llave, con una foto nueva.
      const { rows } = await db.query<{ cuerpo: string }>(
        "select prosrc as cuerpo from pg_proc where oid = 'vicino_guard.reporte_con_ritmo()'::regprocedure");
      const cuerpo = (rows[0]?.cuerpo ?? "").replace(/--[^\n]*/g, "");
      const llave = cuerpo.indexOf("pg_advisory_xact_lock(");
      assert.ok(llave >= 0 && cuerpo.indexOf("FROM public.reports") > llave, "el conteo va despues de la llave");
    });

    await prueba("el ocultado automatico sigue: a los 3 reportes, o al primero de seguridad infantil hasta 3 al dia", async () => {
      const oculto = async (id: string) =>
        (await db.query<{ is_hidden: boolean }>("select is_hidden from public.products_services where id = $1", [id])).rows[0]?.is_hidden;
      const uno = await reportar(ana);
      await reportar(beto, "spam", uno);
      assert.equal(await oculto(uno), false);
      await reportar(caro, "spam", uno);
      assert.equal(await oculto(uno), true);

      const vistos: Array<boolean | undefined> = [];
      for (let i = 0; i < 4; i++) vistos.push(await oculto(await reportar(ana, "child_safety")));
      assert.deepEqual(vistos, [true, true, true, false]);
    });

    await prueba("lo que escribe el servidor sin la sesion de nadie no pasa por estas reglas", async () => {
      for (let i = 0; i < POR_HORA + 2; i++) await nuevoReporte(db, ana, "listing", randomUUID());
      assert.equal(await contar("reports"), POR_HORA + 2);
      await noCabe(ana);
    });

    // -----------------------------------------------------------------------
    // Correos
    // -----------------------------------------------------------------------
    await prueba("cada reporte manda su correo; los de seguridad infantil, hasta 10 por cuenta y hora", async () => {
      await varios(POR_HORA, ana, "child_safety");
      const { rows } = await db.query<{ id: string }>("select id from public.reports");
      assert.deepEqual((await correos(db)).sort(), rows.map((f) => f.id).sort());

      const cuantosTras = async (accion: Promise<unknown>) => {
        await accion;
        return (await correos(db)).length;
      };
      await envejecer(ana, 59);
      assert.equal(await cuantosTras(reportar(ana, "child_safety")), 10, "se guarda, pero ya no manda correo");
      assert.equal(await contar("critical_reports"), 11);
      assert.equal(await cuantosTras(reportar(beto, "child_safety")), 11, "el tope es de cada cuenta");
      assert.equal(await cuantosTras(reportar(ana)), 12, "los demas motivos tienen su propio tope");
      await envejecer(ana, 61);
      assert.equal(await cuantosTras(reportar(ana, "child_safety")), 13, "pasada la hora vuelve a avisar");
    });

    await prueba("si llegan mas de 10 de seguridad infantil en un mismo envio, salen 10 correos y no cero", async () => {
      const juntos = await envio(POR_HORA + 2, "child_safety");
      await comoUsuario(db, ana, () => db.query(juntos, [ana]));
      assert.deepEqual([await contar("critical_reports"), (await correos(db)).length], [POR_HORA + 2, POR_HORA]);
    });

    await prueba("sin el secreto del correo, el reporte se guarda igual", async () => {
      await db.exec("delete from vault.decrypted_secrets where name = 'webhook_secret'");
      await reportar(ana, "child_safety");
      assert.deepEqual([await contar("reports"), (await correos(db)).length], [1, 0]);
    });

    // -----------------------------------------------------------------------
    // El hilo de un evento
    // -----------------------------------------------------------------------
    const eventoDeAna = async () => {
      const comunidad = await nuevaComunidad(db, ana);
      for (const quien of [beto, caro, dani]) await nuevoMiembro(db, comunidad, quien);
      return nuevoEvento(db, ana, comunidad);
    };
    const borrarHilo = (hilo: string) => comoUsuario(db, ana, () => db.query(BORRAR_HILO, [hilo]));
    const seOculto = async (evento: string) => (await db.query<{ o: boolean }>(
      "select oculto_por_moderacion as o from public.community_events where id = $1", [evento])).rows[0]?.o;
    const hiloDe = async (evento: string) =>
      (await db.query<{ post_id: string | null }>("select post_id from public.community_events where id = $1", [evento])).rows[0]?.post_id;

    await prueba("al borrar el hilo se vuelve a contar: con 3 reportes abiertos entre los dos, el evento se oculta", async () => {
      const evento = await eventoDeAna();
      await nuevoReporte(db, beto, "community_post", evento.hilo);
      await nuevoReporte(db, caro, "community_post", evento.hilo);
      await nuevoReporte(db, dani, "community_event", evento.id);
      assert.equal(await seOculto(evento.id), false);
      await borrarHilo(evento.hilo);
      assert.equal(await hiloDe(evento.id), null, "el hilo si se borro");
      assert.equal(await seOculto(evento.id), true);
    });

    await prueba("no cuentan los cerrados, los de cuentas borradas ni dos veces la misma persona", async () => {
      const evento = await eventoDeAna();
      await nuevoReporte(db, beto, "community_post", evento.hilo);
      await nuevoReporte(db, caro, "community_event", evento.id);
      await nuevoReporte(db, caro, "community_post", evento.hilo);
      await nuevoReporte(db, dani, "community_event", evento.id, { estado: "dismissed" });
      await db.exec("alter table public.reports alter column reporter_id drop not null");
      await nuevoReporte(db, null, "community_event", evento.id);
      await borrarHilo(evento.hilo);
      assert.equal(await hiloDe(evento.id), null);
      assert.equal(await seOculto(evento.id), false);
    });

    /** Desde aqui, cambiar esas filas falla, como cuando no se consigue un candado. */
    const reportesDelEvento = async (evento: string) => (await db.query<{ reason: string }>(
      `select reason::text from public.reports
        where target_type = 'community_event' and target_id = $1 and status = 'pending' order by 1`, [evento],
    )).rows.map((f) => f.reason);

    await prueba("si uno de seguridad infantil no se puede pasar al evento, el hilo no se borra", async () => {
      const evento = await eventoDeAna();
      await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety" });
      await fallaAlCambiar(db, "reports", "target_id", "old.reason = 'child_safety'");
      await comoUsuario(db, ana, () => rechaza(db, BORRAR_HILO, [evento.hilo], "55P03", /fallo simulado/));
      assert.equal(await hiloDe(evento.id), evento.hilo);
    });

    await prueba("si falla pasar los demas, el hilo se borra y los de seguridad infantil ya se pasaron", async () => {
      const evento = await eventoDeAna();
      await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety" });
      await nuevoReporte(db, caro, "community_post", evento.hilo);
      await fallaAlCambiar(db, "reports", "target_id", "old.reason <> 'child_safety'");
      await borrarHilo(evento.hilo);
      assert.equal(await hiloDe(evento.id), null);
      assert.deepEqual(await reportesDelEvento(evento.id), ["child_safety"]);
    });

    await prueba("si falla volver a contar, el hilo se borra y los reportes se quedan en el evento", async () => {
      const evento = await eventoDeAna();
      await nuevoReporte(db, beto, "community_post", evento.hilo);
      await nuevoReporte(db, caro, "community_post", evento.hilo);
      await nuevoReporte(db, dani, "community_event", evento.id);
      await fallaAlCambiar(db, "community_events", "oculto_por_moderacion", "true");
      await borrarHilo(evento.hilo);
      assert.equal(await hiloDe(evento.id), null);
      assert.deepEqual([await seOculto(evento.id), await reportesDelEvento(evento.id)], [false, ["spam", "spam", "spam"]]);
    });

    // -----------------------------------------------------------------------
    // Forma y vuelta atras
    // -----------------------------------------------------------------------
    await check("solo cambia lo previsto: tres cuerpos, una funcion y su disparador, una politica y el largo del comentario", async () => {
      const ficha = await fichaDeFunciones(db);
      const previa = new Map(antes.funciones.map((f) => [f.firma, f]));
      const nuevas = ficha.filter((f) => !previa.has(f.firma));
      assert.deepEqual(nuevas.map((f) => f.firma), [NUEVA]);
      assert.equal(nuevas[0]?.permisos, "postgres:EXECUTE");
      assert.match(nuevas[0]?.forma ?? "", /^t v search_path=""/);
      assert.ok(nuevas[0]?.nota, "dice para que sirve");
      const distintas = ficha.filter((f) => previa.has(f.firma) && previa.get(f.firma)?.cuerpo !== f.cuerpo);
      assert.deepEqual(distintas.map((f) => f.firma), CAMBIAN);
      const sinCuerpo = (f: (typeof ficha)[number]) => ({ ...f, cuerpo: "", nota: "" });
      assert.deepEqual(ficha.filter((f) => previa.has(f.firma)).map(sinCuerpo), antes.funciones.map(sinCuerpo),
        "ni permisos ni forma de las que ya estaban");

      const ahora = await permisosYPoliticas(db);
      const menos = antes.permisos.filter((linea) => !ahora.includes(linea));
      const mas = ahora.filter((linea) => !antes.permisos.includes(linea));
      assert.deepEqual(menos.map((linea) => linea.slice(0, POLITICA.length)), [POLITICA]);
      assert.equal(mas.length, 2);
      assert.match(mas[0] ?? "", /^disparador reports CREATE TRIGGER trg_reports_contenido BEFORE INSERT /);
      // Que se puede reportar lo dice el disparador; la politica, a nombre de quien.
      assert.ok(mas[1]?.startsWith(POLITICA));
      assert.match(mas[1] ?? "", /check \(\( SELECT auth\.uid\(\) AS uid\) = reporter_id\)$/);
      assert.deepEqual(await limiteDeTexto(), ["CHECK ((char_length(description) <= 500))"]);
    });

    await check("la reversion se niega si una migracion posterior cambio una de sus funciones", async () => {
      const { rows } = await db.query<{ definicion: string }>(
        "select pg_get_functiondef('vicino_guard.reporte_con_ritmo()'::regprocedure) as definicion");
      const definicion = rows[0]?.definicion ?? "";
      await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
      const cambiada = await estado(db);
      await assert.rejects(revertir(db, REVERSION), /cambio despues de esta migracion/);
      assert.deepEqual(await estado(db), cambiada);
      await db.exec(definicion);
    });

    await check("la reversion deja todo como estaba y se puede repetir", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
        assert.deepEqual(await limiteDeTexto(), []);
      }
    });

    await check("despues de revertir se puede volver a aplicar", async () => {
      await aplicar(db, MIGRACION);
      await deshaciendo(db, async () => {
        await varios(POR_HORA, ana);
        await noCabe(ana);
      });
    });
  } finally {
    await db.close();
  }
  terminar();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
