// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261228000600_verificacion_con_lo_que_se_enseno: al decidir una verificacion tambien cuentan
// el tipo de documento y la universidad que enseno el panel, y una solicitud por decidir no guarda textos
// de mas de 2048 bytes.
//
// Las tablas, politicas, permisos, disparadores y funciones salen de las migraciones
// (lib/pglite-moderacion.ts). Cada comprobacion corre en una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-verificacion-con-lo-que-se-enseno-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approveVerificationSchema, type FotosMostradas } from "../packages/shared/src/validators/admin";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir,
} from "./lib/pglite-moderacion";

const DECIDIR = "20261226000200_decidir_verificacion_con_fotos";
const PERMISOS = "20261226000300_decidir_verificacion_permisos";
const PREVIAS = [
  "20261221201500_moderacion_permisos_del_equipo", "20261223235930_bitacora_de_verificaciones", DECIDIR, PERMISOS,
];
const NUEVA = "20261228000600_verificacion_con_lo_que_se_enseno";
const migracion = (nombre: string) => `supabase/migrations/${nombre}.sql`;
const reversion = (nombre: string) => `docs/rollback/${nombre}_rollback.sql`;

const COMPARA = "vicino_guard.verificacion_con_estas_fotos(uuid,jsonb)";
const TOPE = "seller_verification_textos_hasta_2048";
const APROBAR = "select public.aprobar_verificacion_con_fotos($1, $2, $3) as r";
const RECHAZAR = "select public.rechazar_verificacion_con_fotos($1, $2, $3) as r";

const SUBIDA = "2026-12-23T18:00:00.123999Z";
const VERSION = "2026-12-23T18:00:00.123Z";

const COLUMNA = { selfie: "selfie_url", frente: "ine_front_url", reverso: "ine_back_url" } as const;
type Ranura = keyof typeof COLUMNA;
const RANURAS = Object.keys(COLUMNA) as Ranura[];
/** Los textos que viajan con la decision. */
const TEXTOS = [...Object.values(COLUMNA), "document_type", "university_name"];

const CREDENCIAL = "Credencial Universitaria";

/** La forma que acepta la accion del panel. */
const comoElPanel = (mostrado: FotosMostradas) => approveVerificationSchema.shape.fotos.parse(mostrado);

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    // Lo que el arnes no trae y aqui importa: dos cosas de storage.objects, y que una sesion pueda consultar
    // user_roles (lo hace la politica del admin en verificaciones). Sin mas politicas no ve ninguno.
    await db.exec(`
      alter table storage.objects add column updated_at timestamptz default now();
      create unique index bucketid_objname on storage.objects (bucket_id, name);
      grant select on public.user_roles to authenticated;`);
    for (const previa of PREVIAS) await aplicar(db, migracion(previa));

    const [admin, moderador, ana, beto, vieja, aprobada] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
      await nuevoPerfil(db),
    ];
    await darRol(db, admin, "admin");
    await darRol(db, moderador, "moderator");

    /** estado() no trae los CHECK. */
    const todo = async () => ({
      ...(await estado(db)),
      topes: (await db.query<{ nombre: string; revisado: boolean; condicion: string }>(
        `select conname as nombre, convalidated as revisado, pg_get_constraintdef(oid) as condicion from pg_constraint
          where conrelid = 'public.seller_verification'::regclass and contype = 'c' order by 1`)).rows,
    });
    const antes = await todo();

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    /** Una solicitud con sus tres archivos, y lo que el panel enseno de ella. */
    const nueva = async (dueno: string, tipo: string | null = CREDENCIAL, universidad: string | null = "BUAP") => {
      const foto = (ranura: Ranura) => ({ ruta: `${dueno}/${ranura}-${randomUUID()}`, version: VERSION });
      const mostrado = comoElPanel({
        selfie: foto("selfie"), frente: foto("frente"), reverso: foto("reverso"), tipo, universidad,
      });
      for (const ranura of RANURAS) {
        await db.query("insert into storage.objects (bucket_id, name, updated_at) values ('verification-documents', $1, $2)",
          [mostrado[ranura].ruta, SUBIDA]);
      }
      const { rows } = await db.query<{ id: string }>(
        `insert into public.seller_verification
           (user_id, status, document_type, university_name, selfie_url, ine_front_url, ine_back_url, submitted_at)
         values ($1, 'pending', $2, $3, $4, $5, $6, now()) returning id`,
        [dueno, tipo, universidad, mostrado.selfie.ruta, mostrado.frente.ruta, mostrado.reverso.ruta]);
      return { id: rows[0]?.id ?? "", dueno, mostrado: mostrado as Record<string, unknown> };
    };
    type Solicitud = Awaited<ReturnType<typeof nueva>>;
    const poner = (id: string, columna: string, valor: string | null) =>
      db.query(`update public.seller_verification set ${columna} = $2 where id = $1`, [id, valor]);
    /** Lo que manda un panel que no conoce el tipo ni la universidad. */
    const soloFotos = (s: Solicitud): Solicitud =>
      ({ ...s, mostrado: Object.fromEntries(RANURAS.map((ranura) => [ranura, s.mostrado[ranura]])) });

    const alAprobar = ({ id, dueno, mostrado }: Solicitud) => [id, dueno, JSON.stringify(mostrado)];
    const alRechazar = ({ id, mostrado }: Solicitud) => [id, "Foto borrosa", JSON.stringify(mostrado)];
    const aprobar = (s: Solicitud) => comoUsuario(db, admin, () => db.query(APROBAR, alAprobar(s)));
    const rechazar = (s: Solicitud) => comoUsuario(db, admin, () => db.query(RECHAZAR, alRechazar(s)));

    /** Ni aprobar ni rechazar: la base contesta PT409 con ese motivo y sin ids ni rutas. */
    const ninguna = (s: Solicitud, motivo: string, cual?: string) => comoUsuario(db, admin, async () => {
      for (const [sql, parametros] of [[APROBAR, alAprobar(s)], [RECHAZAR, alRechazar(s)]] as const) {
        await db.exec("savepoint conflicto");
        let error: { code?: string; hint?: string; message?: string } | undefined;
        try {
          await db.query(sql, [...parametros]);
        } catch (e) {
          error = e as typeof error;
        }
        await db.exec("rollback to savepoint conflicto; release savepoint conflicto");
        assert.deepEqual([error?.code, error?.hint], ["PT409", motivo], `${cual ?? ""}: ${error?.message ?? "paso"}`);
        assert.doesNotMatch(error?.message ?? "", /[0-9a-f]{8}-|BUAP|Credencial/, "el mensaje no lleva datos");
      }
    });

    const quedo = async (id: string) => (await db.query(
      `select v.status::text as estado, p.is_verified as insignia, p.verified_at is not null as con_fecha, p.trust_points as puntos,
              (select count(*)::int from public.audit_log a where a.target_id = v.id::text) as anotadas
         from public.seller_verification v join public.profiles p on p.id = v.user_id where v.id = $1`, [id])).rows[0];
    const PENDIENTE = { estado: "pending", insignia: false, con_fecha: false, puntos: 0, anotadas: 0 };
    const APROBADA = { estado: "approved", insignia: true, con_fecha: true, puntos: 30, anotadas: 1 };
    const RECHAZADA = { estado: "rejected", insignia: false, con_fecha: false, puntos: 0, anotadas: 1 };

    // -----------------------------------------------------------------------
    // Antes de aplicarla
    // -----------------------------------------------------------------------
    await prueba("el panel que manda el tipo y la universidad tambien decide con la base de antes", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await aprobar(una);
      await rechazar(otra);
      assert.deepEqual([await quedo(una.id), await quedo(otra.id)], [APROBADA, RECHAZADA]);
    });

    /** Dos solicitudes que ya pasaban del tope: una por decidir y otra aprobada. */
    const larga = `https://ejemplo.supabase.co/storage/v1/object/sign/verification-documents/x?token=${"a".repeat(3000)}`;
    const viejas = (await db.query<{ id: string; fila: unknown }>(
      `insert into public.seller_verification (user_id, status, document_type, university_name, selfie_url, ine_front_url, ine_back_url)
       select u, s::public.verification_status, $4, $4, $3, $3, $3 from (values ($1::uuid, 'pending'), ($2, 'approved')) t (u, s)
       returning id, to_jsonb(seller_verification) as fila`, [vieja, aprobada, larga, "Ñ".repeat(3000)])).rows;
    const [porDecidir = "", conInsignia = ""] = viejas.map((v) => v.id);

    await check("se niega si la comparacion no es la conocida, o si falta", async () => {
      const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [COMPARA]);
      const original = rows[0]?.d ?? "";
      const otra = original.replace("RETURN v_todas;", "RETURN v_todas ;");
      assert.notEqual(otra, original);
      await db.exec(otra);
      try {
        const conOtra = await todo();
        await assert.rejects(aplicar(db, migracion(NUEVA)), /No se aplica nada/);
        assert.deepEqual(await todo(), conOtra);
      } finally {
        await db.exec(original);
      }
      assert.deepEqual(await todo(), antes);

      await revertir(db, reversion(PERMISOS));
      await revertir(db, reversion(DECIDIR));
      const sinElla = await todo();
      await assert.rejects(aplicar(db, migracion(NUEVA)), /No se aplica nada/);
      assert.deepEqual(await todo(), sinElla);
      for (const previa of [DECIDIR, PERMISOS]) await aplicar(db, migracion(previa));
      assert.deepEqual(await todo(), antes);
    });

    await check("se aplica, se puede repetir, y solo cambia la comparacion y agrega el tope", async () => {
      await aplicar(db, migracion(NUEVA));
      const despues = await todo();
      await aplicar(db, migracion(NUEVA));
      assert.deepEqual(await todo(), despues);

      const sinCuerpo = (fichas: typeof despues.funciones) => fichas.map(({ firma, permisos, forma }) => ({ firma, permisos, forma }));
      assert.deepEqual(sinCuerpo(despues.funciones), sinCuerpo(antes.funciones));
      assert.deepEqual(despues.funciones.filter((f, i) => f.cuerpo !== antes.funciones[i]?.cuerpo).map((f) => f.firma), [COMPARA]);
      assert.deepEqual(despues.funciones.filter((f, i) => f.nota !== antes.funciones[i]?.nota).map((f) => f.firma), [COMPARA]);
      assert.deepEqual(despues.permisos, antes.permisos);
      assert.deepEqual(despues.topes.map((t) => [t.nombre, t.revisado]), [[TOPE, false]]);
    });
    const conNueva = await todo();

    // -----------------------------------------------------------------------
    // El tipo de documento y la universidad
    // -----------------------------------------------------------------------
    const DATOS: Array<[string | null, string | null]> = [[CREDENCIAL, "BUAP"], ["INE", null], [null, null]];
    await prueba("con el mismo tipo y la misma universidad se decide, tambien si la solicitud no los trae", async () => {
      for (const [tipo, universidad] of DATOS) {
        await db.exec("savepoint caso");
        const [una, otra] = [await nueva(ana, tipo, universidad), await nueva(beto, tipo, universidad)];
        await aprobar(una);
        await rechazar(otra);
        assert.deepEqual([await quedo(una.id), await quedo(otra.id)], [APROBADA, RECHAZADA], `${tipo} ${universidad}`);
        await db.exec("rollback to savepoint caso");
      }
    });

    await prueba("si el tipo o la universidad ya son otros, no cambia nada", async () => {
      const cambios: Array<[(typeof DATOS)[number], string, string | null]> = [
        [[CREDENCIAL, "BUAP"], "document_type", "INE"],
        [[CREDENCIAL, "BUAP"], "document_type", null],
        [[CREDENCIAL, "BUAP"], "university_name", "UDLAP"],
        [[CREDENCIAL, "BUAP"], "university_name", null],
        [[null, null], "document_type", "INE"],
        [[null, null], "university_name", "BUAP"],
      ];
      for (const [[tipo, universidad], columna, valor] of cambios) {
        const cual = `${tipo}, ${universidad}: ${columna} pasa a ${valor}`;
        await db.exec("savepoint caso");
        const s = await nueva(ana, tipo, universidad);
        await db.exec("savepoint cambio");
        await poner(s.id, columna, valor);
        await ninguna(s, "fotos_cambiaron", cual);
        assert.deepEqual(await quedo(s.id), PENDIENTE, cual);
        await db.exec("rollback to savepoint cambio");
        await aprobar(s);
        assert.deepEqual(await quedo(s.id), APROBADA, `${cual}: sin el cambio, si entra`);
        await db.exec("rollback to savepoint caso");
      }
      assert.deepEqual(await bitacora(db), []);
    });

    await prueba("lo que no llega no se compara: quien manda solo las fotos sigue decidiendo", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await poner(una.id, "document_type", "INE");
      await poner(una.id, "university_name", null);
      await ninguna({ ...soloFotos(una), mostrado: { ...soloFotos(una).mostrado, tipo: CREDENCIAL } }, "fotos_cambiaron");
      await ninguna({ ...soloFotos(una), mostrado: { ...soloFotos(una).mostrado, universidad: "BUAP" } }, "fotos_cambiaron");
      await aprobar(soloFotos(una));
      await rechazar(soloFotos(otra));
      assert.deepEqual([await quedo(una.id), await quedo(otra.id)], [APROBADA, RECHAZADA]);
    });

    // -----------------------------------------------------------------------
    // Lo que ya se comprobaba
    // -----------------------------------------------------------------------
    for (const ranura of RANURAS) {
      await prueba(`${ranura}: si ya no es la que se enseno, no cambia nada`, async () => {
        const s = await nueva(ana);
        const { ruta } = s.mostrado[ranura] as { ruta: string };
        const otra = `${ana}/${ranura}-${randomUUID()}`;
        await db.query("insert into storage.objects (bucket_id, name, updated_at) values ('verification-documents', $1, $2)", [otra, SUBIDA]);
        const cambios: Record<string, () => Promise<unknown>> = {
          "otra ruta": () => poner(s.id, COLUMNA[ranura], otra),
          "otro archivo en la misma ruta": () => db.query(
            "update storage.objects set updated_at = '2026-12-23T18:00:01Z' where name = $1", [ruta]),
          "ya no esta el archivo": () => db.query("delete from storage.objects where name = $1", [ruta]),
          "ya no esta en la solicitud": () => poner(s.id, COLUMNA[ranura], null),
        };
        for (const [cual, cambiar] of Object.entries(cambios)) {
          await db.exec("savepoint cambio");
          await cambiar();
          for (const mando of [s, soloFotos(s)]) await ninguna(mando, "fotos_cambiaron", cual);
          assert.deepEqual(await quedo(s.id), PENDIENTE, cual);
          await db.exec("rollback to savepoint cambio");
        }

        const sinVer = { ...s, mostrado: { ...s.mostrado, [ranura]: { ruta, version: null } } };
        await comoUsuario(db, admin, () => rechaza(db, APROBAR, alAprobar(sinVer), "PT409", /Falta enseñar alguna foto/));
        await rechazar(sinVer);
        assert.deepEqual(await quedo(s.id), RECHAZADA);
      });
    }

    await prueba("sin nada que comparar no se decide", async () => {
      const s = await nueva(ana);
      for (const mostrado of [{}, [], null, "tipo", { tipo: CREDENCIAL, universidad: "BUAP" }]) {
        await ninguna({ ...s, mostrado: mostrado as Record<string, unknown> }, "fotos_cambiaron", JSON.stringify(mostrado));
      }
      await comoUsuario(db, admin, () => rechaza(db, APROBAR, [s.id, ana, null], "PT409", /cambiaron/));
      assert.deepEqual(await quedo(s.id), PENDIENTE);
    });

    await prueba("se decide una sola vez, aunque despues cambien los datos", async () => {
      const s = await nueva(ana);
      await aprobar(s);
      await ninguna(s, "ya_decidida");
      await poner(s.id, "document_type", "INE");
      await ninguna(s, "ya_decidida");
      assert.deepEqual(await quedo(s.id), APROBADA);
    });

    await prueba("solo decide un admin, y a los demas se les contesta lo mismo en todos los casos", async () => {
      const s = await nueva(ana);
      const otroTipo = { ...s, mostrado: { ...s.mostrado, tipo: "INE" } };
      for (const quien of [ana, beto, moderador]) {
        await comoUsuario(db, quien, async () => {
          for (const caso of [s, otroTipo, { ...s, id: randomUUID() }]) {
            await rechaza(db, APROBAR, alAprobar(caso), "42501", /Solo un admin/);
            await rechaza(db, RECHAZAR, alRechazar(caso), "42501", /Solo un admin/);
          }
        });
      }
      for (const rol of ["authenticated", "anon", "service_role"] as const) {
        await comoUsuario(db, admin, () => rechaza(db, "select vicino_guard.verificacion_con_estas_fotos($1, $2)",
          [s.id, JSON.stringify(s.mostrado)], "42501", /permission denied/), rol);
      }
      assert.deepEqual(await quedo(s.id), PENDIENTE);
    });

    // -----------------------------------------------------------------------
    // El tope de largo
    // -----------------------------------------------------------------------
    await prueba("quien vende no guarda un texto de mas de 2048 bytes en una solicitud por decidir", async () => {
      const s = await nueva(ana);
      for (const columna of TEXTOS) {
        for (const estatus of ["pending", null]) {
          const crear = `insert into public.seller_verification (user_id, status, ${columna}) values ($1, $2::public.verification_status, $3)`;
          await comoUsuario(db, ana, async () => {
            for (const largo of ["a".repeat(2049), "ñ".repeat(1025)]) {
              await rechaza(db, crear, [ana, estatus, largo], "23514", new RegExp(TOPE));
              await rechaza(db, `update public.seller_verification set ${columna} = $2 where id = $1`, [s.id, largo], "23514", new RegExp(TOPE));
            }
            await db.query(crear, [ana, estatus, "a".repeat(2048)]);
            await db.query(crear, [ana, estatus, null]);
          });
        }
      }
    });

    await prueba("lo que la base guarda cabe en lo que manda el panel", async () => {
      const firmado = `https://ejemplo.supabase.co/storage/v1/object/sign/verification-documents/${ana}/selfie-1767000000000.png?token=${"a".repeat(600)}`;
      for (const texto of ["a".repeat(2048), "ñ".repeat(1024), "🪪".repeat(512), firmado]) {
        const { rows } = await comoUsuario(db, ana, () => db.query<{ id: string }>(
          `insert into public.seller_verification (user_id, status, document_type, university_name, selfie_url, ine_front_url, ine_back_url)
           values ($1, 'pending', $2, $2, $2, $2, $2) returning id`, [ana, texto]));
        const foto = { ruta: texto, version: null };
        const mostrado = comoElPanel({ selfie: foto, frente: foto, reverso: foto, tipo: texto, universidad: texto });
        const id = rows[0]?.id ?? "";
        await rechazar({ id, dueno: ana, mostrado });
        assert.deepEqual(await quedo(id), RECHAZADA);
      }
    });

    await check("las que ya pasaban del tope se quedan como estaban", async () => {
      const { rows } = await db.query("select id, to_jsonb(v) as fila from public.seller_verification v where id = any($1) order by status", [
        [porDecidir, conInsignia]]);
      assert.deepEqual(rows, viejas);
    });

    await prueba("y se pueden decidir, vaciar y retirar", async () => {
      const foto = { ruta: larga, version: null };
      const mostrado = { selfie: foto, frente: foto, reverso: foto, tipo: "Ñ".repeat(3000), universidad: "Ñ".repeat(3000) };
      await rechazar({ id: porDecidir, dueno: vieja, mostrado });
      assert.deepEqual(await quedo(porDecidir), RECHAZADA);
      await db.query("update public.seller_verification set status = 'rejected' where id = $1", [conInsignia]);
      for (const id of [porDecidir, conInsignia]) {
        await db.query("update public.seller_verification set selfie_url = null, ine_front_url = null, ine_back_url = null where id = $1", [id]);
      }
      // Al volver a enviarla ya cuenta el tope.
      await comoUsuario(db, vieja, () => rechaza(db, "update public.seller_verification set status = 'pending' where id = $1",
        [porDecidir], "23514", new RegExp(TOPE)));
    });

    await prueba("la linea de la cabecera retira una insignia ya dada", async () => {
      const cabecera = await leerDelRepo(migracion(NUEVA));
      const linea = /^-- Para retirar una insignia ya dada: (UPDATE [^;]+);/m.exec(cabecera)?.[1] ?? "";
      const s = await nueva(ana);
      await aprobar(s);
      assert.deepEqual(await quedo(s.id), APROBADA);
      await db.query(linea.replace("'…'", "$1"), [ana]);
      assert.deepEqual(await quedo(s.id), RECHAZADA);
    });

    // -----------------------------------------------------------------------
    // El regreso
    // -----------------------------------------------------------------------
    await check("el regreso se niega si la comparacion ya es otra", async () => {
      const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [COMPARA]);
      const original = rows[0]?.d ?? "";
      await db.exec(original.replace("RETURN v_todas;", "RETURN v_todas ;"));
      try {
        const conOtra = await todo();
        await assert.rejects(revertir(db, reversion(NUEVA)), /No se deshace nada/);
        assert.deepEqual(await todo(), conOtra);
      } finally {
        await db.exec(original);
      }
      assert.deepEqual(await todo(), conNueva);
    });

    await check("el regreso deja todo como estaba, se puede repetir, y se puede volver a aplicar", async () => {
      for (const _ of ["una vez", "otra vez"]) {
        await revertir(db, reversion(NUEVA));
        assert.deepEqual(await todo(), antes);
      }
      await deshaciendo(db, async () => {
        const [una, otra] = [await nueva(ana), await nueva(beto)];
        await aprobar(una);
        await rechazar(otra);
        assert.deepEqual([await quedo(una.id), await quedo(otra.id)], [APROBADA, RECHAZADA]);
      });
      await aplicar(db, migracion(NUEVA));
      assert.deepEqual(await todo(), conNueva);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
