// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223150000_seguridad_infantil_lo_decide_un_admin: los reportes de algo que esta
// oculto y reportado por seguridad infantil los cierra un admin, de uno en uno o todos a la vez.
// Lo demas lo sigue cerrando todo el equipo.
//
// Las tablas, politicas, disparadores y funciones salen de las migraciones
// (lib/pglite-reportes.ts). Cada comprobacion corre en una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-seguridad-infantil-lo-decide-un-admin-sql.ts
import assert from "node:assert/strict";
import { comoUsuario, darRol, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearMarcador, deshaciendo, estado, leerDelRepo, nuevaPublicacion, nuevaResena, nuevoEvento,
  nuevoMensaje, nuevoProducto, nuevoReporte, rechaza, revertir,
} from "./lib/pglite-moderacion";
import { crearBaseDeReportes } from "./lib/pglite-reportes";

const NOMBRE = "20261223150000_seguridad_infantil_lo_decide_un_admin";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const NUEVA = "vicino_guard.lo_decide_un_admin(text,uuid)";
const CAMBIAN = [
  "public.moderate_dismiss_reports_for_target_atomic(public.report_target_type,uuid)",
  "public.moderate_resolve_report_atomic(uuid,text,boolean,text)",
];

/** Las que van antes, en su orden. */
const PREVIAS = [
  "20261221190500_reports_columnas_del_cliente",
  "20261221201500_moderacion_permisos_del_equipo",
  "20261221203500_reports_tipo_evento",
  "20261221203600_moderacion_de_eventos",
  "20261221220500_reportes_ritmo_y_aviso_anotado",
  "20261222160000_reportes_comprobados",
  "20261222170000_restauracion_y_resenas",
  "20261222230000_reportes_ritmo_por_motivo",
].map((nombre) => `supabase/migrations/${nombre}.sql`);

const CERRAR = "select public.moderate_resolve_report_atomic($1, $2, $3, null)";
const CERRAR_TODOS = "select public.moderate_dismiss_reports_for_target_atomic($1::public.report_target_type, $2) as n";
const MARCAR = "select public.moderate_set_content_hidden($1, $2, $3)";
const SOLO_ADMIN = /reportado por seguridad infantil/;
const INFANTIL = { motivo: "child_safety" };

/** Tipo en reports: tipo en el panel, tabla y columna de la marca. */
const TIPOS = {
  listing: ["product", "products_services", "is_hidden"],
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
    const equipo = await nuevoPerfil(db);
    await darRol(db, admin, "admin");
    await darRol(db, equipo, "moderator");
    const [ana, beto, caro, dani] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    const comunidad = await nuevaComunidad(db, ana);
    for (const quien of [beto, caro, dani]) await nuevoMiembro(db, comunidad, quien);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const cerrar = (quien: string, reporte: string, como: "resolved" | "dismissed", ocultar = false) =>
      comoUsuario(db, quien, () => db.query(CERRAR, [reporte, como, ocultar]));
    const cerrarTodos = async (quien: string, tipo: string, id: string) =>
      (await comoUsuario(db, quien, () => db.query<{ n: number }>(CERRAR_TODOS, [tipo, id]))).rows[0]?.n;
    /** De ninguna de las cuatro formas, y sin dejar rastro. */
    const noLoCierra = async (tipo: string, id: string, reporte: string) => {
      const [antes, anotado] = [await estadoDe(reporte), (await bitacora(db)).length];
      for (const datos of [["resolved", false], ["resolved", true], ["dismissed", false]] as const) {
        await comoUsuario(db, equipo, () => rechaza(db, CERRAR, [reporte, ...datos], "42501", SOLO_ADMIN));
      }
      await comoUsuario(db, equipo, () => rechaza(db, CERRAR_TODOS, [tipo, id], "42501", SOLO_ADMIN));
      assert.deepEqual([await estadoDe(reporte), (await bitacora(db)).length], [antes, anotado]);
    };
    const estadoDe = async (id: string) =>
      (await db.query<{ e: string }>("select status::text as e from public.reports where id = $1", [id])).rows[0]?.e;
    const oculto = async (tipo: Tipo, id: string) => {
      const [, tabla, columna] = TIPOS[tipo];
      return (await db.query<{ o: boolean }>(`select ${columna} as o from public.${tabla} where id = $1`, [id])).rows[0]?.o;
    };
    /** Uno de cada tipo, de ana, y quien lo reporta: a la tercera de una cuenta ya no se oculta solo. */
    const unoDeCada = async (): Promise<Array<[Tipo, string, string]>> => [
      ["listing", await nuevoProducto(db, ana), beto],
      ["review", await nuevaResena(db, ana, beto), caro],
      ["message", (await nuevoMensaje(db, ana, beto)).id, beto],
      ["community_post", await nuevaPublicacion(db, comunidad, ana), caro],
      ["community_event", (await nuevoEvento(db, ana, comunidad)).id, dani],
    ];

    for (const previa of PREVIAS) await aplicar(db, previa);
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
    });

    await check("la migracion se aplica y se puede repetir, tambien con saltos de linea de Windows", async () => {
      await aplicar(db, MIGRACION);
      const una = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
      await db.exec((await leerDelRepo(MIGRACION)).replaceAll("\n", "\r\n"));
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), una);
    });

    await prueba("lo oculto y reportado por seguridad infantil lo cierra un admin, de cada tipo", async () => {
      for (const [tipo, id, quien] of await unoDeCada()) {
        const reporte = await nuevoReporte(db, quien, tipo, id, INFANTIL);
        assert.equal(await oculto(tipo, id), true, `${tipo} se oculto al primero`);
        await noLoCierra(tipo, id, reporte);
        await cerrar(admin, reporte, "dismissed");
        assert.equal(await estadoDe(reporte), "dismissed", tipo);
      }
    });

    await prueba("un admin tambien los cierra todos de una vez", async () => {
      const id = await nuevoProducto(db, ana);
      const reportes = [
        await nuevoReporte(db, beto, "listing", id, INFANTIL),
        await nuevoReporte(db, caro, "listing", id),
        await nuevoReporte(db, dani, "listing", id, { estado: "reviewed" }),
      ];
      assert.equal(await cerrarTodos(admin, "listing", id), 3);
      for (const reporte of reportes) assert.equal(await estadoDe(reporte), "dismissed");
      assert.equal(await cerrarTodos(admin, "listing", id), 0, "ya no queda ninguno abierto");
    });

    await prueba("vale para los demas reportes de ese contenido, y con el de seguridad infantil ya cerrado", async () => {
      const id = await nuevaPublicacion(db, comunidad, ana);
      const primero = await nuevoReporte(db, beto, "community_post", id, INFANTIL);
      const otro = await nuevoReporte(db, caro, "community_post", id);
      await noLoCierra("community_post", id, otro);
      await cerrar(admin, primero, "resolved");
      await noLoCierra("community_post", id, otro);
      await comoUsuario(db, admin, () => db.query(MARCAR, ["community_post", id, false]));
      await cerrar(equipo, otro, "dismissed");
      assert.equal(await estadoDe(otro), "dismissed", "un admin lo devolvio: ya no hay nada oculto");
    });

    await prueba("un evento y su hilo van juntos", async () => {
      const evento = await nuevoEvento(db, ana, comunidad);
      await nuevoReporte(db, beto, "community_post", evento.hilo, INFANTIL);
      await noLoCierra("community_event", evento.id, await nuevoReporte(db, caro, "community_event", evento.id));
      const otro = await nuevoEvento(db, ana, comunidad);
      await nuevoReporte(db, beto, "community_event", otro.id, INFANTIL);
      await noLoCierra("community_post", otro.hilo, await nuevoReporte(db, caro, "community_post", otro.hilo));
    });

    await prueba("lo reportado por otro motivo lo sigue cerrando todo el equipo, este oculto o no", async () => {
      for (const [tipo, id, quien] of await unoDeCada()) {
        const [uno, dos] = [await nuevoReporte(db, quien, tipo, id), await nuevoReporte(db, quien === caro ? beto : caro, tipo, id)];
        await cerrar(equipo, uno, "resolved", true);
        assert.deepEqual([await estadoDe(uno), await oculto(tipo, id)], ["resolved", true], tipo);
        assert.equal(await cerrarTodos(equipo, tipo, id), 1, tipo);
        assert.equal(await estadoDe(dos), "dismissed", tipo);
      }
    });

    await prueba("si sigue a la vista, el equipo lo puede ocultar y cerrar, o desestimar", async () => {
      for (let i = 0; i < 3; i++) await nuevoReporte(db, beto, "listing", await nuevoProducto(db, ana), INFANTIL);
      const [uno, dos, tres] = [await nuevoProducto(db, ana), await nuevoProducto(db, ana), await nuevoProducto(db, ana)];
      const reportes: string[] = [];
      for (const id of [uno, dos, tres]) {
        reportes.push(await nuevoReporte(db, beto, "listing", id, INFANTIL));
        assert.equal(await oculto("listing", id), false, "a partir del cuarto ya no se oculta solo");
      }
      await cerrar(equipo, reportes[0] ?? "", "resolved", true);
      assert.deepEqual([await estadoDe(reportes[0] ?? ""), await oculto("listing", uno)], ["resolved", true]);
      await cerrar(equipo, reportes[1] ?? "", "dismissed");
      assert.equal(await cerrarTodos(equipo, "listing", tres), 1);
      assert.deepEqual([await oculto("listing", dos), await oculto("listing", tres)], [false, false]);
    });

    await prueba("un reporte de una cuenta lo sigue cerrando todo el equipo: suspenderla ya era de admin", async () => {
      const reporte = await nuevoReporte(db, beto, "user", ana, INFANTIL);
      await comoUsuario(db, admin, () => db.query(MARCAR, ["profile", ana, true]));
      await cerrar(equipo, reporte, "resolved");
      assert.equal(await estadoDe(reporte), "resolved");
    });

    await prueba("lo propio se sigue rechazando antes, tambien a un admin", async () => {
      const id = await nuevoProducto(db, admin);
      const reporte = await nuevoReporte(db, beto, "listing", id, INFANTIL);
      await comoUsuario(db, admin, () => rechaza(db, CERRAR, [reporte, "dismissed", false], "42501", /contenido propio/));
      await comoUsuario(db, admin, () => rechaza(db, CERRAR_TODOS, ["listing", id], "42501", /contenido propio/));
    });

    await prueba("al cerrarlos todos, el que entra despues de preguntar se queda abierto", async () => {
      // PGlite tiene una sola conexion: el reporte de otra persona lo guarda aqui la propia
      // pregunta, que es el ultimo momento en que puede entrar sin que la regla lo vea.
      const id = await nuevoProducto(db, ana);
      const uno = await nuevoReporte(db, beto, "listing", id);
      await db.exec(`
        create or replace function vicino_guard.lo_decide_un_admin(p_tipo text, p_id uuid) returns boolean
        language plpgsql as $$
        begin
          insert into public.reports (reporter_id, target_type, target_id, reason)
          values ('${caro}', p_tipo::public.report_target_type, p_id, 'child_safety');
          return false;
        end $$;`);
      assert.equal(await cerrarTodos(equipo, "listing", id), 1);
      const { rows } = await db.query("select reason::text as motivo, status::text as estado from public.reports where target_id = $1 order by 1", [id]);
      assert.deepEqual(rows, [{ motivo: "child_safety", estado: "pending" }, { motivo: "spam", estado: "dismissed" }]);
      assert.equal(await estadoDe(uno), "dismissed");
    });

    await check("solo cambian las dos de cerrar, y la nueva no la ejecuta ninguna sesion", async () => {
      const ahora = await estado(db);
      const previas = new Map(antes.funciones.map((f) => [f.firma, JSON.stringify(f)]));
      const distintas = ahora.funciones.filter((f) => previas.get(f.firma) !== JSON.stringify(f));
      assert.deepEqual(distintas.map((f) => f.firma), [...CAMBIAN, NUEVA]);
      assert.deepEqual(ahora.permisos, antes.permisos);
      const { rows } = await db.query(
        `select rol from unnest(array['anon', 'authenticated', 'service_role']) as rol
          where has_function_privilege(rol, $1, 'EXECUTE')`, [NUEVA]);
      assert.deepEqual(rows, []);
    });

    await check("la reversion lo deja como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      const puesta = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), puesta);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
