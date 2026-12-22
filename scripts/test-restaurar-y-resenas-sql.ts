// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222170000_restauracion_y_resenas: que lo reportado por seguridad
// infantil solo lo devuelve un admin, tambien si se borra el hilo de un evento; que
// ese motivo cabe aunque la misma persona ya lo hubiera reportado por otro, y que las
// resenas se moderan solo por el panel.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-reportes.ts). Cada comprobacion corre en una transaccion que se
// deshace, asi que no dependen unas de otras.
//
//   pnpm exec tsx scripts/test-restaurar-y-resenas-sql.ts
import assert from "node:assert/strict";
import { comoUsuario, darRol, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearMarcador, deshaciendo, estado, fichaDeFunciones, nuevaPublicacion, nuevaResena, nuevoEvento,
  nuevoMensaje, nuevoProducto, nuevoReporte, permisosYPoliticas, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { crearBaseDeReportes, fallaAlCambiar, nuevaVenta } from "./lib/pglite-reportes";
import { RECHAZOS_DE_REPORTE } from "../apps/web/lib/moderation/rechazos-de-reporte";

const NOMBRE = "20261222170000_restauracion_y_resenas";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

const NUEVA = "vicino_guard.reportado_por_seguridad_infantil(text,uuid)";
const CAMBIAN = [
  "public.auto_hide_on_threshold()",
  "public.moderate_set_content_hidden(text,uuid,boolean)",
  "vicino_guard.hilo_pasa_sus_reportes()",
  "vicino_guard.reporte_oculta_evento()",
];

/** Las que van antes; la ultima es la que esta exige. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
  "20261222160000_reportes_comprobados",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

const OCULTAR = "select public.moderate_set_content_hidden($1, $2, $3)";
const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, $3, null)";
const BORRAR_HILO = "select public.eliminar_publicacion_comunidad($1)";
const ABRIR_HILO = "select public.editar_evento_comunidad($1, 'Otro titulo', now() + interval '4 days', 'Parque del barrio')";
const REPORTAR = `insert into public.reports (reporter_id, target_type, target_id, reason)
  values ($1, $2::public.report_target_type, $3, $4::public.report_reason)`;
const SOLO_ADMIN = /seguridad infantil/;

/** Tipo en el panel, tipo en reports, tabla y columna de la marca. */
const TIPOS = {
  product: ["listing", "products_services", "is_hidden"],
  review: ["review", "reviews", "is_hidden"],
  message: ["message", "messages", "is_hidden"],
  community_post: ["community_post", "community_posts", "is_hidden"],
  community_event: ["community_event", "community_events", "oculto_por_moderacion"],
} as const;
type Tipo = keyof typeof TIPOS;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseDeReportes();
  try {
    const admin = await nuevoPerfil(db);
    const modM = await nuevoPerfil(db);
    const ana = await nuevoPerfil(db);
    const beto = await nuevoPerfil(db);
    const caro = await nuevoPerfil(db);
    const dani = await nuevoPerfil(db);
    await darRol(db, admin, "admin");
    await darRol(db, modM, "moderator");
    const comunidad = await nuevaComunidad(db, ana);
    for (const quien of [beto, caro, dani]) await nuevoMiembro(db, comunidad, quien);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    for (const previa of PREVIAS.slice(0, -1)) await aplicar(db, previa);
    await check("se niega si falta la que va antes", async () => {
      const sinElla = await estado(db);
      await assert.rejects(aplicar(db, MIGRACION), /falta aplicar 20261222160000/);
      assert.deepEqual(await estado(db), sinElla);
    });
    await aplicar(db, PREVIAS.at(-1) ?? "");
    const antes = await estado(db);
    const indices = async () => (await db.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname = 'public' and tablename = 'reports' order by 1")).rows;
    const indicesAntes = await indices();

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
    });

    await check("la migracion se aplica y se puede repetir", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    const ponerMarca = (quien: string, tipo: Tipo, id: string, oculto: boolean) =>
      comoUsuario(db, quien, () => db.query(OCULTAR, [tipo, id, oculto]));
    const noRestaura = (tipo: Tipo, id: string) =>
      comoUsuario(db, modM, () => rechaza(db, OCULTAR, [tipo, id, false], "42501", SOLO_ADMIN));
    const oculto = async (tipo: Tipo, id: string) => {
      const [, tabla, columna] = TIPOS[tipo];
      return (await db.query<{ o: boolean }>(`select ${columna} as o from public.${tabla} where id = $1`, [id])).rows[0]?.o;
    };
    const borrarHilo = (hilo: string) => comoUsuario(db, ana, () => db.query(BORRAR_HILO, [hilo]));
    const hiloDe = async (evento: string) =>
      (await db.query<{ post_id: string | null }>("select post_id from public.community_events where id = $1", [evento])).rows[0]?.post_id;
    /** Uno de cada tipo, de ana. */
    const unoDeCada = async (): Promise<Array<[Tipo, string]>> => [
      ["product", await nuevoProducto(db, ana)],
      ["review", await nuevaResena(db, ana, beto)],
      ["message", (await nuevoMensaje(db, ana, beto)).id],
      ["community_post", await nuevaPublicacion(db, comunidad, ana)],
      ["community_event", (await nuevoEvento(db, ana, comunidad)).id],
    ];

    // -----------------------------------------------------------------------
    // Restaurar
    // -----------------------------------------------------------------------
    await prueba("lo reportado por seguridad infantil lo restaura un admin; un moderador no, ni con el reporte ya cerrado", async () => {
      const quienes = [beto, caro, dani, beto, caro];
      for (const [i, [tipo, id]] of (await unoDeCada()).entries()) {
        const reporte = await nuevoReporte(db, quienes[i] ?? beto, TIPOS[tipo][0], id, { motivo: "child_safety" });
        assert.equal(await oculto(tipo, id), true, `${tipo} se oculto al primero`);
        await noRestaura(tipo, id);
        await comoUsuario(db, modM, () => db.query(CERRAR, [reporte, "dismissed", false]));
        await noRestaura(tipo, id);
        assert.equal(await oculto(tipo, id), true, tipo);
        await ponerMarca(admin, tipo, id, false);
        assert.equal(await oculto(tipo, id), false, tipo);
      }
      const anotado = (await bitacora(db)).filter((f) => f.action.startsWith("unhide"));
      assert.equal(anotado.length, 5);
      assert.ok(anotado.every((f) => f.actor_id === admin), "del intento del moderador no queda nada");
    });

    await prueba("lo que se oculto por otra cosa lo sigue restaurando un moderador", async () => {
      for (const [tipo, id] of await unoDeCada()) {
        for (const quien of [beto, caro, dani]) await nuevoReporte(db, quien, TIPOS[tipo][0], id);
        await ponerMarca(modM, tipo, id, true);
        await ponerMarca(modM, tipo, id, false);
        assert.equal(await oculto(tipo, id), false, tipo);
      }
    });

    await prueba("ocultar lo reportado por seguridad infantil sigue siendo de todo el equipo", async () => {
      const [producto, otro] = [await nuevoProducto(db, ana), await nuevoProducto(db, ana)];
      for (let i = 0; i < 3; i++) await nuevoReporte(db, beto, "listing", await nuevoProducto(db, ana), { motivo: "child_safety" });
      const cuarto = await nuevoReporte(db, beto, "listing", producto, { motivo: "child_safety" });
      assert.equal(await oculto("product", producto), false, "el cuarto de la misma cuenta ya no oculta solo");
      await comoUsuario(db, modM, () => db.query(CERRAR, [cuarto, "resolved", true]));
      assert.equal(await oculto("product", producto), true);
      await noRestaura("product", producto);
      await ponerMarca(modM, "product", otro, true);
      await ponerMarca(modM, "product", otro, false);
    });

    await prueba("la regla mira los reportes con la fila ya tomada", async () => {
      // PGlite tiene una sola conexion. Si un reporte entra a la vez, uno de los
      // dos espera por la fila: preguntar despues de escribirla es lo que hace
      // que el que restaura lo vea.
      const { rows } = await db.query<{ cuerpo: string }>(
        "select prosrc as cuerpo from pg_proc where oid = 'public.moderate_set_content_hidden(text,uuid,boolean)'::regprocedure");
      const cuerpo = rows[0]?.cuerpo ?? "";
      const pregunta = cuerpo.indexOf("reportado_por_seguridad_infantil(");
      assert.ok(pregunta > cuerpo.lastIndexOf("SET is_hidden") && pregunta > cuerpo.indexOf("moderar_evento("));
      assert.ok(pregunta < cuerpo.indexOf("INSERT INTO public.audit_log"));
    });

    await prueba("restaurar lo que no existe responde lo mismo que antes", async () => {
      await comoUsuario(db, modM, () => rechaza(
        db, OCULTAR, ["product", "00000000-0000-4000-8000-000000000009", false], "P0002", /target no encontrado/));
    });

    // -----------------------------------------------------------------------
    // Quien ya lo reporto por otro motivo
    // -----------------------------------------------------------------------
    await prueba("quien ya lo reporto por otro motivo lo puede reportar por seguridad infantil, una vez", async () => {
      const criticos = async () => (await db.query("select 1 from public.critical_reports")).rows.length;
      const habia = await criticos();
      // A una cuenta solo le ocultan los tres primeros del dia; el mensaje es de ana a beto.
      const quienes = { product: caro, review: dani, message: beto, community_post: beto, community_event: caro };
      for (const [tipo, id] of await unoDeCada()) {
        const quien = quienes[tipo];
        const reporta = (motivo: string) => comoUsuario(db, quien, () => db.query(REPORTAR, [quien, TIPOS[tipo][0], id, motivo]));
        await reporta("spam");
        assert.equal(await oculto(tipo, id), false, tipo);
        await reporta("child_safety");
        assert.equal(await oculto(tipo, id), true, tipo);
        for (const otraVez of ["fraud_or_scam", "child_safety"]) {
          await comoUsuario(db, quien, () => rechaza(
            db, REPORTAR, [quien, TIPOS[tipo][0], id, otraVez], "23505", RECHAZOS_DE_REPORTE["23505"]!.enLaBase));
        }
      }
      assert.equal(await criticos(), habia + 5);
    });

    await prueba("a los tres se oculta por los demas motivos; los de seguridad infantil tienen su propia regla", async () => {
      // A partir del cuarto del dia de cada quien, los de seguridad infantil no ocultan.
      for (const quien of [beto, dani]) {
        for (let i = 0; i < 3; i++) await nuevoReporte(db, quien, "listing", await nuevoProducto(db, ana), { motivo: "child_safety" });
      }
      for (const [tipo, id] of await unoDeCada()) {
        if (tipo === "message") continue; // los mensajes no se ocultan a los tres
        const reporta = (quien: string, motivo = "spam") => nuevoReporte(db, quien, TIPOS[tipo][0], id, { motivo });
        await reporta(beto, "child_safety");
        await reporta(dani, "child_safety");
        await reporta(caro);
        await reporta(beto);
        assert.equal(await oculto(tipo, id), false, `${tipo}: por los demas motivos van dos`);
        await reporta(dani);
        assert.equal(await oculto(tipo, id), true, `${tipo}: por los demas motivos van tres`);
      }
    });

    // -----------------------------------------------------------------------
    // Un evento y su hilo
    // -----------------------------------------------------------------------
    await prueba("un evento y su hilo van juntos: reportar uno protege a los dos", async () => {
      for (const reportado of ["evento", "hilo"] as const) {
        const evento = await nuevoEvento(db, ana, comunidad);
        await (reportado === "evento"
          ? nuevoReporte(db, beto, "community_event", evento.id, { motivo: "child_safety" })
          : nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety" }));
        await noRestaura("community_event", evento.id);
        await noRestaura("community_post", evento.hilo);
        assert.deepEqual([await oculto("community_event", evento.id), await oculto("community_post", evento.hilo)], [true, true]);
        const { rows } = await db.query<{ e: boolean; h: boolean }>(
          `select vicino_guard.reportado_por_seguridad_infantil('community_event', $1) as e,
                  vicino_guard.reportado_por_seguridad_infantil('community_post', $2) as h`, [evento.id, evento.hilo]);
        assert.deepEqual(rows, [{ e: true, h: true }], reportado);
      }
    });

    await prueba("borrar el hilo no quita la regla, con el reporte abierto o cerrado", async () => {
      for (const estado of ["pending", "dismissed"]) {
        const evento = await nuevoEvento(db, ana, comunidad);
        await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety", estado });
        await borrarHilo(evento.hilo);
        assert.equal(await hiloDe(evento.id), null);
        await noRestaura("community_event", evento.id);

        // Al restaurarlo y editarlo se abre otro hilo, que sigue protegido.
        await ponerMarca(admin, "community_event", evento.id, false);
        await comoUsuario(db, ana, () => db.query(ABRIR_HILO, [evento.id]));
        const otro = await hiloDe(evento.id);
        assert.ok(otro && otro !== evento.hilo);
        await noRestaura("community_post", otro ?? "");
      }
    });

    await prueba("si el hilo se borra mientras se restaura, la regla mira el evento", async () => {
      for (const reportado of ["evento", "hilo"] as const) {
        const evento = await nuevoEvento(db, ana, comunidad);
        await (reportado === "evento"
          ? nuevoReporte(db, beto, "community_event", evento.id, { motivo: "child_safety" })
          : nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety" }));
        // PGlite tiene una sola conexion: al ir a escribir el hilo, ya no esta.
        await db.exec(`
          create or replace function public.borrar_a_la_vez() returns trigger language plpgsql security definer as $f$
          begin delete from public.community_posts where id = old.id; return null; end $f$;
          create or replace trigger borrar_a_la_vez before update of is_hidden on public.community_posts
            for each row when (old.id = '${evento.hilo}') execute function public.borrar_a_la_vez();`);
        await noRestaura("community_post", evento.hilo);
        assert.equal(await oculto("community_event", evento.id), true, reportado);
      }
    });

    await prueba("restaurar el hilo es restaurar su evento, con la llave que toma un reporte del evento", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await db.query("update public.community_posts set is_hidden = true where id = $1", [evento.hilo]);
      assert.equal(await oculto("community_event", evento.id), true);
      const conLlave = async () => (await db.query(
        `select 1 from pg_locks where locktype = 'advisory' and granted
            and ((classid::bigint << 32) | objid::bigint) = hashtextextended('comunidad:mando:' || $1, 0)`,
        [comunidad])).rows.length > 0;
      assert.equal(await conLlave(), false);
      await ponerMarca(modM, "community_post", evento.hilo, false);
      assert.equal(await conLlave(), true);
      assert.deepEqual([await oculto("community_event", evento.id), await oculto("community_post", evento.hilo)], [false, false]);
      assert.deepEqual((await bitacora(db)).map((f) => f.action), ["unhide_community_post"]);
    });

    await prueba("al borrar el hilo pasa cada reporte, aunque esa persona ya tenga en el evento uno de la otra clase", async () => {
      for (const [enElEvento, enElHilo, estado] of [
        ["spam", "child_safety", "pending"], ["spam", "child_safety", "dismissed"], ["child_safety", "spam", "pending"],
      ] as const) {
        const evento = await nuevoEvento(db, ana, comunidad);
        await nuevoReporte(db, beto, "community_event", evento.id, { motivo: enElEvento });
        await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: enElHilo, estado });
        await borrarHilo(evento.hilo);
        assert.equal(await hiloDe(evento.id), null);
        const { rows } = await db.query<{ reason: string }>(
          "select reason::text from public.reports where target_type = 'community_event' and target_id = $1 order by 1", [evento.id]);
        assert.deepEqual(rows.map((f) => f.reason), ["child_safety", "spam"], `${enElHilo} ${estado}`);
        await noRestaura("community_event", evento.id);
      }
    });

    await prueba("si esa persona ya reporto las dos cosas por seguridad infantil, el hilo se borra y la regla sigue", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await nuevoReporte(db, beto, "community_event", evento.id, { motivo: "child_safety" });
      await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety" });
      await nuevoReporte(db, beto, "community_event", evento.id);
      await nuevoReporte(db, beto, "community_post", evento.hilo);
      await borrarHilo(evento.hilo);
      assert.equal(await hiloDe(evento.id), null);
      await noRestaura("community_event", evento.id);
    });

    await prueba("si uno de seguridad infantil no se puede pasar, aunque este cerrado, el hilo no se borra", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety", estado: "dismissed" });
      await fallaAlCambiar(db, "reports", "target_id", "old.reason = 'child_safety'");
      await comoUsuario(db, ana, () => rechaza(db, BORRAR_HILO, [evento.hilo], "55P03", /fallo simulado/));
      assert.equal(await hiloDe(evento.id), evento.hilo);
    });

    await prueba("un fallo al pasar los demas, o al contarlos, no impide borrar el hilo", async () => {
      for (const [tabla, columna, cuales] of [
        ["reports", "target_id", "old.reason <> 'child_safety'"],
        ["community_events", "oculto_por_moderacion", "true"],
      ] as const) {
        const evento = await nuevoEvento(db, ana, comunidad);
        for (const quien of [caro, dani]) await nuevoReporte(db, quien, "community_post", evento.hilo);
        await nuevoReporte(db, beto, "community_event", evento.id);
        await db.exec("savepoint sin_fallo");
        await fallaAlCambiar(db, tabla, columna, cuales);
        await borrarHilo(evento.hilo);
        assert.equal(await hiloDe(evento.id), null, columna);
        assert.equal(await oculto("community_event", evento.id), false, columna);
        await db.exec("rollback to savepoint sin_fallo");
      }
    });

    await prueba("al borrar el hilo se siguen contando solo los abiertos, no los cerrados que pasan", async () => {
      // Con el de caro en el evento: con uno mas en el hilo son dos y no se oculta; con dos, tres y si.
      for (const [enElHilo, seOculta] of [[[dani], false], [[dani, modM], true]] as const) {
        const evento = await nuevoEvento(db, ana, comunidad);
        await nuevoReporte(db, beto, "community_post", evento.hilo, { motivo: "child_safety", estado: "dismissed" });
        await ponerMarca(admin, "community_event", evento.id, false);
        await nuevoReporte(db, caro, "community_event", evento.id);
        for (const quien of enElHilo) await nuevoReporte(db, quien, "community_post", evento.hilo);
        assert.equal(await oculto("community_event", evento.id), false);
        await borrarHilo(evento.hilo);
        assert.equal(await hiloDe(evento.id), null, "el hilo si se borro");
        assert.equal(await oculto("community_event", evento.id), seOculta);
      }
    });

    await prueba("al contar otra vez tampoco suman los cerrados, los de seguridad infantil ni los de cuentas borradas", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await nuevoReporte(db, admin, "community_event", evento.id, { motivo: "child_safety" });
      await ponerMarca(admin, "community_event", evento.id, false);
      for (const quien of [beto, caro]) await nuevoReporte(db, quien, "community_post", evento.hilo);
      const cerrado = await nuevoReporte(db, dani, "community_post", evento.hilo, { estado: "dismissed" });
      await db.exec("alter table public.reports alter column reporter_id drop not null");
      await nuevoReporte(db, null, "community_event", evento.id);
      await nuevoReporte(db, dani, "community_event", evento.id, { estado: "dismissed" });
      await borrarHilo(evento.hilo);
      assert.equal(await hiloDe(evento.id), null);
      assert.equal(await oculto("community_event", evento.id), false, "de personas y por los demas motivos hay dos");
      const { rows } = await db.query<{ target_id: string }>("select target_id from public.reports where id = $1", [cerrado]);
      assert.equal(rows[0]?.target_id, evento.hilo);
    });

    // -----------------------------------------------------------------------
    // Resenas
    // -----------------------------------------------------------------------
    await prueba("con una sesion nadie borra resenas ni toca las ajenas, tampoco un admin", async () => {
      const [sobreAdmin, ajena] = [await nuevaResena(db, ana, admin), await nuevaResena(db, ana, beto)];
      const { id: venta, producto } = await nuevaVenta(db, caro, beto);
      for (const quien of [admin, modM, ana]) {
        await comoUsuario(db, quien, async () => {
          for (const id of [sobreAdmin, ajena]) {
            await rechaza(db, "delete from public.reviews where id = $1", [id], "42501", /denied for table reviews/);
          }
        });
      }
      await comoUsuario(db, admin, async () => {
        const { affectedRows } = await db.query("update public.reviews set respuesta = 'Otra' where id = $1", [ajena]);
        assert.equal(affectedRows, 0);
        await rechaza(db,
          `insert into public.reviews (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating)
           values ($1, $2, $3, $4, 'buyer_to_seller', 5)`, [venta, producto, caro, beto], "42501", /row-level security/);
      });
      assert.equal((await db.query("select 1 from public.reviews")).rows.length, 2);
    });

    await prueba("quien compro escribe su resena y quien la recibio la responde, como antes", async () => {
      const { id: venta, producto } = await nuevaVenta(db, caro, admin);
      const { rows } = await comoUsuario(db, caro, () => db.query<{ id: string }>(
        `insert into public.reviews (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating)
         values ($1, $2, $3, $4, 'buyer_to_seller', 4) returning id`, [venta, producto, caro, admin]));
      const { affectedRows } = await comoUsuario(db, admin, () =>
        db.query("update public.reviews set respuesta = 'Gracias', respuesta_fecha = now() where id = $1", [rows[0]?.id]));
      assert.equal(affectedRows, 1);
    });

    await prueba("el equipo sigue leyendo las ocultas y las modera desde el panel, con su fila en la bitacora", async () => {
      const resena = await nuevaResena(db, ana, beto);
      await ponerMarca(modM, "review", resena, true);
      const laVe = async (quien: string) => comoUsuario(db, quien, async () =>
        (await db.query("select 1 from public.reviews where id = $1", [resena])).rows.length === 1);
      assert.deepEqual([await laVe(admin), await laVe(modM), await laVe(caro)], [true, true, false]);
      await ponerMarca(admin, "review", resena, false);
      assert.equal(await laVe(caro), true);
      assert.deepEqual((await bitacora(db)).map((f) => f.action), ["hide_review", "unhide_review"]);
    });

    // -----------------------------------------------------------------------
    // Forma y vuelta atras
    // -----------------------------------------------------------------------
    await check("solo cambia lo previsto: cuatro cuerpos, una funcion, un indice y las reglas de reviews", async () => {
      const ficha = await fichaDeFunciones(db);
      const previa = new Map(antes.funciones.map((f) => [f.firma, f]));
      const nuevas = ficha.filter((f) => !previa.has(f.firma));
      assert.deepEqual(nuevas.map((f) => f.firma), [NUEVA]);
      assert.equal(nuevas[0]?.permisos, "postgres:EXECUTE");
      assert.match(nuevas[0]?.forma ?? "", /search_path=""/);
      assert.ok(nuevas[0]?.nota, "dice para que sirve");
      const distintas = ficha.filter((f) => previa.has(f.firma) && previa.get(f.firma)?.cuerpo !== f.cuerpo);
      assert.deepEqual(distintas.map((f) => f.firma), CAMBIAN);
      const sinCuerpo = (f: (typeof ficha)[number]) => ({ ...f, cuerpo: "", nota: "" });
      assert.deepEqual(ficha.filter((f) => previa.has(f.firma)).map(sinCuerpo), antes.funciones.map(sinCuerpo),
        "ni permisos ni forma de las que ya estaban");

      const ahora = await permisosYPoliticas(db);
      const sobra = (a: string[], b: string[]) => a.filter((linea) => !b.includes(linea)).map((l) => l.split(" ").slice(0, 4).join(" "));
      assert.deepEqual(sobra(antes.permisos, ahora), [
        "politica reviews.Admin can manage",
        "tabla public.reviews authenticated:DELETE",
      ]);
      assert.deepEqual(sobra(ahora, antes.permisos), []);

      const [viejos, vigentes] = [indicesAntes.map((i) => i.indexdef), (await indices()).map((i) => i.indexdef)];
      assert.deepEqual(viejos.filter((i) => !vigentes.includes(i)).map((i) => i.split(" ON ")[0]),
        ["CREATE UNIQUE INDEX reports_reporter_target_unique"]);
      assert.deepEqual(vigentes.filter((i) => !viejos.includes(i)), [
        "CREATE UNIQUE INDEX reports_reporter_target_child_safety_unique ON public.reports USING btree "
        + "(reporter_id, target_type, target_id, ((reason = 'child_safety'::report_reason)))",
      ]);
    });

    await check("la reversion se niega si una migracion posterior cambio una de sus funciones", async () => {
      const { rows } = await db.query<{ definicion: string }>(
        "select pg_get_functiondef('public.moderate_set_content_hidden(text,uuid,boolean)'::regprocedure) as definicion");
      const definicion = rows[0]?.definicion ?? "";
      await db.exec(definicion.replace("BEGIN", "BEGIN -- otra version"));
      const cambiada = await estado(db);
      await assert.rejects(revertir(db, REVERSION), /cambio despues de esta migracion/);
      assert.deepEqual(await estado(db), cambiada);
      await db.exec(definicion);
    });

    await check("si alguien ya tiene los dos reportes, la reversion no los toca y deja la cuenta de los demas motivos", async () => {
      const producto = await nuevoProducto(db, ana);
      await nuevoReporte(db, beto, "listing", producto);
      const segundo = await nuevoReporte(db, beto, "listing", producto, { motivo: "child_safety", estado: "dismissed" });
      const vigentes = await indices();
      await revertir(db, REVERSION);
      assert.deepEqual(await indices(), vigentes);
      const cuerpos = async () => new Map((await fichaDeFunciones(db)).map((f) => [f.firma, f.cuerpo]));
      const previos = new Map(antes.funciones.map((f) => [f.firma, f.cuerpo]));
      const ahora = await cuerpos();
      assert.deepEqual(CAMBIAN.filter((firma) => ahora.get(firma) !== previos.get(firma)),
        ["public.auto_hide_on_threshold()", "vicino_guard.reporte_oculta_evento()"]);
      assert.equal((await db.query("select 1 from public.reports where target_id = $1", [producto])).rows.length, 2);

      await db.exec("begin; set local session_replication_role = replica");
      await db.query("delete from public.critical_reports where report_id = $1", [segundo]);
      await db.query("delete from public.reports where target_id = $1", [producto]);
      await db.exec("commit");
    });

    await check("la reversion deja todo como estaba y se puede repetir", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
        assert.deepEqual(await indices(), indicesAntes);
      }
    });

    await check("despues de revertir se puede volver a aplicar", async () => {
      await aplicar(db, MIGRACION);
      await deshaciendo(db, async () => {
        const producto = await nuevoProducto(db, ana);
        await nuevoReporte(db, beto, "listing", producto, { motivo: "child_safety" });
        await noRestaura("product", producto);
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
