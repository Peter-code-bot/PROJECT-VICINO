// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261226000200_decidir_verificacion_con_fotos y 20261226000300_decidir_verificacion_permisos:
// la decision sobre una verificacion lleva las fotos que se ensenaron, y se toma una sola vez.
//
// Las tablas, politicas, permisos, disparadores y funciones salen de las migraciones
// (lib/pglite-moderacion.ts). Cada comprobacion corre en una transaccion que se deshace.
//
// PGlite tiene una sola conexion: dos decisiones a la vez se prueban una detras de otra, y aparte
// que la solicitud queda bloqueada mientras se compara.
//
//   pnpm exec tsx scripts/test-decidir-verificacion-con-fotos-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approveVerificationSchema } from "../packages/shared/src/validators/admin";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, rechaza, revertir,
} from "./lib/pglite-moderacion";

const PREVIAS = [
  "supabase/migrations/20261221201500_moderacion_permisos_del_equipo.sql",
  "supabase/migrations/20261223235930_bitacora_de_verificaciones.sql",
];
const DECIDIR = "20261226000200_decidir_verificacion_con_fotos";
const PERMISOS = "20261226000300_decidir_verificacion_permisos";
const migracion = (nombre: string) => `supabase/migrations/${nombre}.sql`;
const reversion = (nombre: string) => `docs/rollback/${nombre}_rollback.sql`;

const COMPARA = "vicino_guard.verificacion_con_estas_fotos(uuid,jsonb)";
const CON_FOTOS = ["public.aprobar_verificacion_con_fotos(uuid,uuid,jsonb)", "public.rechazar_verificacion_con_fotos(uuid,text,jsonb)"];
const ATOMICAS = ["public.approve_verification_atomic(uuid,uuid)", "public.reject_verification_atomic(uuid,text)"];

const APROBAR = "select public.aprobar_verificacion_con_fotos($1, $2, $3) as r";
const RECHAZAR = "select public.rechazar_verificacion_con_fotos($1, $2, $3) as r";

// La base guarda microsegundos y Storage contesta milisegundos.
const SUBIDA = "2026-12-23T18:00:00.123999Z";
const VERSION = "2026-12-23T18:00:00.123Z";

const COLUMNA = { selfie: "selfie_url", frente: "ine_front_url", reverso: "ine_back_url" } as const;
type Ranura = keyof typeof COLUMNA;
const RANURAS = Object.keys(COLUMNA) as Ranura[];

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    // Lo que el arnes no trae de storage.objects y aqui importa.
    await db.exec(`
      alter table storage.objects add column updated_at timestamptz default now();
      create unique index bucketid_objname on storage.objects (bucket_id, name);`);
    for (const previa of PREVIAS) await aplicar(db, previa);

    const [adminA, adminB, moderador, ana, beto] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    for (const id of [adminA, adminB]) await darRol(db, id, "admin");
    await darRol(db, moderador, "moderator");
    const antes = await estado(db);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const subir = (ruta: string, cuando = SUBIDA) => db.query(
      `insert into storage.objects (bucket_id, name, updated_at) values ('verification-documents', $1, $2)
       on conflict (bucket_id, name) do update set updated_at = excluded.updated_at`, [ruta, cuando]);

    /** Una solicitud con sus tres archivos, y sus fotos con la forma que acepta la accion del panel. */
    const nueva = async (dueno: string, status: string | null = "pending") => {
      const foto = (ranura: Ranura) => ({ ruta: `${dueno}/${ranura}-${randomUUID()}`, version: VERSION });
      const fotos = approveVerificationSchema.shape.fotos.parse({
        ...Object.fromEntries(RANURAS.map((r) => [r, foto(r)])), tipo: "INE", universidad: null,
      });
      for (const ranura of RANURAS) await subir(String(fotos[ranura].ruta));
      const { rows } = await db.query<{ id: string }>(
        `insert into public.seller_verification (user_id, status, document_type, selfie_url, ine_front_url, ine_back_url, submitted_at)
         values ($1, $2::public.verification_status, 'INE', $3, $4, $5, now()) returning id`,
        [dueno, status, fotos.selfie.ruta, fotos.frente.ruta, fotos.reverso.ruta]);
      return { id: rows[0]?.id ?? "", dueno, fotos };
    };
    type Solicitud = Awaited<ReturnType<typeof nueva>>;
    const poner = (id: string, ranura: Ranura, ruta: string | null) =>
      db.query(`update public.seller_verification set ${COLUMNA[ranura]} = $2 where id = $1`, [id, ruta]);

    const alAprobar = ({ id, dueno, fotos }: Solicitud) => [id, dueno, JSON.stringify(fotos)];
    const alRechazar = ({ id, fotos }: Solicitud, nota = "Foto borrosa") => [id, nota, JSON.stringify(fotos)];
    const aprobar = async (quien: string, s: Solicitud) =>
      (await comoUsuario(db, quien, () => db.query<{ r: Record<string, unknown> }>(APROBAR, alAprobar(s)))).rows[0]?.r;
    const rechazar = async (quien: string, s: Solicitud, nota?: string) =>
      (await comoUsuario(db, quien, () => db.query<{ r: Record<string, unknown> }>(RECHAZAR, alRechazar(s, nota)))).rows[0]?.r;

    /** La base contesta PT409 con ese motivo. */
    const conflicto = (quien: string, sql: string, parametros: unknown[], motivo: string) => comoUsuario(db, quien, async () => {
      await db.exec("savepoint conflicto");
      let error: { code?: string; hint?: string; message?: string } | undefined;
      try {
        await db.query(sql, parametros);
      } catch (e) {
        error = e as typeof error;
      }
      await db.exec("rollback to savepoint conflicto; release savepoint conflicto");
      assert.deepEqual([error?.code, error?.hint], ["PT409", motivo], error?.message ?? "tenia que fallar y paso");
      assert.doesNotMatch(error?.message ?? "", /[0-9a-f]{8}-/, "el mensaje no lleva rutas ni ids");
    });
    const ninguna = async (s: Solicitud, motivo: string) => {
      await conflicto(adminA, APROBAR, alAprobar(s), motivo);
      await conflicto(adminA, RECHAZAR, alRechazar(s), motivo);
    };

    const quedo = async ({ id }: Solicitud) => (await db.query(
      `select v.status::text as estado, v.reviewed_at is not null as revisada, v.reviewer_note as nota,
              p.is_verified as insignia, p.trust_points as puntos,
              (select count(*)::int from public.audit_log a where a.target_id = v.id::text) as anotadas
         from public.seller_verification v join public.profiles p on p.id = v.user_id where v.id = $1`, [id])).rows[0];
    const PENDIENTE = { estado: "pending", revisada: false, nota: null, insignia: false, puntos: 0, anotadas: 0 };
    const APROBADA = { estado: "approved", revisada: true, nota: null, insignia: true, puntos: 30, anotadas: 1 };
    const RECHAZADA = { estado: "rejected", revisada: true, nota: "Foto borrosa", insignia: false, puntos: 0, anotadas: 1 };

    // -----------------------------------------------------------------------
    // Decidir con las fotos
    // -----------------------------------------------------------------------
    await check("se niega si las funciones que deciden no son las conocidas", async () => {
      for (const firma of ATOMICAS) {
        const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma]);
        const original = rows[0]?.d ?? "";
        const otra = original.replace("INSERT INTO public.audit_log", "INSERT INTO public.audit_log ");
        assert.notEqual(otra, original);
        await db.exec(otra);
        try {
          await assert.rejects(aplicar(db, migracion(DECIDIR)), /No se aplica nada/);
        } finally {
          await db.exec(original);
        }
      }
      assert.deepEqual(await estado(db), antes);
    });

    await check("se aplica, se puede repetir y solo agrega sus funciones", async () => {
      await aplicar(db, migracion(DECIDIR));
      const despues = await estado(db);
      await aplicar(db, migracion(DECIDIR));
      assert.deepEqual(await estado(db), despues);

      const nuevas = despues.funciones.filter((f) => !antes.funciones.some((a) => a.firma === f.firma));
      assert.deepEqual(nuevas.map((f) => [f.firma, f.permisos]), [
        [CON_FOTOS[0], "authenticated:EXECUTE postgres:EXECUTE"],
        [CON_FOTOS[1], "authenticated:EXECUTE postgres:EXECUTE"],
        [COMPARA, "postgres:EXECUTE"],
      ]);
      for (const f of nuevas) assert.match(f.forma, f.firma === COMPARA ? /^f v search_path="" / : /^t v search_path="" /);
      assert.deepEqual(despues.funciones.filter((f) => !nuevas.includes(f)), antes.funciones);
      assert.deepEqual(despues.permisos, antes.permisos);
    });
    const conDecidir = await estado(db);

    await prueba("con las fotos que se ensenaron, aprueba: insignia, puntos y una fila en la bitacora", async () => {
      const s = await nueva(ana);
      assert.deepEqual(await aprobar(adminA, s), { ok: true, verification_id: s.id, user_id: ana });
      assert.deepEqual(await quedo(s), APROBADA);
      assert.deepEqual(await bitacora(db), [
        { actor_id: adminA, action: "approve_verification", target_type: "verification", target_id: s.id, metadata: { userId: ana } },
      ]);
    });

    await prueba("con las fotos que se ensenaron, rechaza: la nota y una fila en la bitacora", async () => {
      const s = await nueva(ana);
      assert.equal((await rechazar(adminA, s, "  Foto borrosa "))?.estado_anterior, "pending");
      assert.deepEqual(await quedo(s), RECHAZADA);
      assert.deepEqual(await bitacora(db), [
        { actor_id: adminA, action: "reject_verification", target_type: "verification", target_id: s.id, metadata: { note: "Foto borrosa" } },
      ]);
    });

    await prueba("una solicitud sin estado cuenta como pendiente", async () => {
      const s = await nueva(ana, null);
      await aprobar(adminA, s);
      assert.deepEqual(await quedo(s), APROBADA);
    });

    // -----------------------------------------------------------------------
    // Las fotos ya son otras
    // -----------------------------------------------------------------------
    for (const ranura of RANURAS) {
      await prueba(`${ranura}: si ya no es la que se enseno, no cambia nada`, async () => {
        const s = await nueva(ana);
        const cambios: Record<string, () => Promise<unknown>> = {
          "otra ruta": async () => {
            const ruta = `${ana}/${ranura}-${randomUUID()}`;
            await subir(ruta);
            await poner(s.id, ranura, ruta);
          },
          "otro archivo en la misma ruta": () => subir(String(s.fotos[ranura].ruta), "2026-12-23T18:00:01Z"),
          "ya no esta el archivo": () => db.query("delete from storage.objects where name = $1", [s.fotos[ranura].ruta]),
          "ya no esta en la solicitud": () => poner(s.id, ranura, null),
        };
        for (const [cual, cambiar] of Object.entries(cambios)) {
          await db.exec("savepoint cambio");
          await cambiar();
          await ninguna(s, "fotos_cambiaron");
          assert.deepEqual(await quedo(s), PENDIENTE, cual);
          await db.exec("rollback to savepoint cambio");
        }
        await aprobar(adminA, s);
        assert.deepEqual(await quedo(s), APROBADA, "sin el cambio, si entra");
      });
    }

    await prueba("si llega una foto que faltaba, tampoco", async () => {
      const s = await nueva(ana);
      await ninguna({ ...s, fotos: { ...s.fotos, reverso: { ruta: null, version: null } } }, "fotos_cambiaron");
      assert.deepEqual(await quedo(s), PENDIENTE);
    });

    await prueba("las fotos de otra solicitud, o ninguna, no sirven", async () => {
      const [s, otra] = [await nueva(ana), await nueva(beto)];
      await ninguna({ ...s, fotos: otra.fotos }, "fotos_cambiaron");
      for (const fotos of ["{}", "[]", "null", null]) {
        await conflicto(adminA, APROBAR, [s.id, ana, fotos], "fotos_cambiaron");
        await conflicto(adminA, RECHAZAR, [s.id, "", fotos], "fotos_cambiaron");
      }
      assert.deepEqual(await quedo(s), PENDIENTE);
    });

    await prueba("una ruta guardada como enlace completo se busca por su nombre en el bucket", async () => {
      const base = "https://ejemplo.supabase.co/storage/v1/object";
      const otro = `${ana}/otro-${randomUUID()}`;
      await subir(otro);
      for (const enlace of [
        (ruta: string) => `${base}/public/verification-documents/${ruta}`,
        (ruta: string) => `${base}/sign/verification-documents/${ruta}?token=abc`,
        // Con dos nombres cuenta el que ensena el panel (extractStoragePath, en page.tsx).
        (ruta: string) => `${base}/public/verification-documents/${ruta}?de=/object/sign/verification-documents/${otro}`,
        (ruta: string) => `${base}/sign/verification-documents/${otro}?de=/object/public/verification-documents/${ruta}`,
      ]) {
        const s = await nueva(ana);
        const nombre = String(s.fotos.selfie.ruta);
        await poner(s.id, "selfie", enlace(nombre));
        const conEnlace = { ...s, fotos: { ...s.fotos, selfie: { ruta: enlace(nombre), version: VERSION } } };
        await db.exec("savepoint cambio");
        await subir(nombre, "2026-12-23T19:00:00Z");
        await ninguna(conEnlace, "fotos_cambiaron");
        await db.exec("rollback to savepoint cambio");
        await rechazar(adminA, conEnlace);
        assert.deepEqual(await quedo(s), RECHAZADA);
      }
    });

    // -----------------------------------------------------------------------
    // Una foto que no se pudo ensenar va sin version
    // -----------------------------------------------------------------------
    await prueba("para aprobar hay que haber ensenado todas; rechazar se puede", async () => {
      for (const ranura of RANURAS) {
        const s = await nueva(ana);
        const { ruta } = s.fotos[ranura];
        const sinVer = { ...s, fotos: { ...s.fotos, [ranura]: { ruta, version: null } } };
        await conflicto(adminA, APROBAR, alAprobar(sinVer), "foto_sin_mostrar");
        assert.deepEqual(await quedo(s), PENDIENTE, ranura);

        await db.exec("savepoint cambio");
        await poner(s.id, ranura, `${ana}/otra`);
        await ninguna(sinVer, "fotos_cambiaron");
        await db.exec("rollback to savepoint cambio");

        await rechazar(adminA, sinVer);
        assert.deepEqual(await quedo(s), RECHAZADA, ranura);
      }
    });

    await prueba("si a la solicitud le falta un documento no se aprueba, pero se puede rechazar", async () => {
      const s = await nueva(ana);
      await poner(s.id, "reverso", null);
      const incompleta = { ...s, fotos: { ...s.fotos, reverso: { ruta: null, version: null } } };
      await comoUsuario(db, adminA, () => rechaza(db, APROBAR, alAprobar(incompleta), "23514", /reverso|document|imagen|foto/i));
      assert.deepEqual(await quedo(s), PENDIENTE);
      await rechazar(adminA, incompleta);
      assert.deepEqual(await quedo(s), RECHAZADA);
    });

    // -----------------------------------------------------------------------
    // Una sola decision
    // -----------------------------------------------------------------------
    await prueba("el segundo toque no repite la decision ni la anota otra vez", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await aprobar(adminA, una);
      await conflicto(adminA, APROBAR, alAprobar(una), "ya_decidida");
      assert.deepEqual(await quedo(una), APROBADA);
      await rechazar(adminA, otra);
      await conflicto(adminA, RECHAZAR, alRechazar(otra, "Otra nota"), "ya_decidida");
      assert.deepEqual(await quedo(otra), RECHAZADA);
    });

    await prueba("si dos administradores deciden, vale la primera", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await aprobar(adminA, una);
      await conflicto(adminB, RECHAZAR, alRechazar(una), "ya_decidida");
      assert.deepEqual(await quedo(una), APROBADA);
      await rechazar(adminB, otra);
      await conflicto(adminA, APROBAR, alAprobar(otra), "ya_decidida");
      assert.deepEqual(await quedo(otra), RECHAZADA);
      assert.deepEqual((await bitacora(db)).map((f) => [f.actor_id, f.action]), [
        [adminA, "approve_verification"], [adminB, "reject_verification"],
      ]);
    });

    await prueba("mientras se comparan las fotos, la solicitud esta bloqueada", async () => {
      const s = await nueva(ana);
      const bloqueo = async () => (await db.query<{ x: string }>(
        "select xmax::text as x from public.seller_verification where id = $1", [s.id])).rows[0]?.x;
      assert.equal(await bloqueo(), "0");
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [adminA]);
      await db.query(`select ${COMPARA.replace("(uuid,jsonb)", "($1, $2)")}`, [s.id, JSON.stringify(s.fotos)]);
      assert.notEqual(await bloqueo(), "0");
    });

    // -----------------------------------------------------------------------
    // Quien puede
    // -----------------------------------------------------------------------
    await prueba("solo decide un admin, y nunca sobre la suya", async () => {
      const [s, decidida] = [await nueva(ana), await nueva(beto)];
      await rechazar(adminA, decidida);
      // A quien no es admin se le contesta lo mismo en todos los casos.
      const casos = [s, { ...s, fotos: decidida.fotos }, { ...s, id: randomUUID() }, decidida];
      for (const quien of [ana, beto, moderador]) {
        await comoUsuario(db, quien, async () => {
          for (const caso of casos) {
            await rechaza(db, APROBAR, alAprobar(caso), "42501", /Solo un admin/);
            await rechaza(db, RECHAZAR, alRechazar(caso), "42501", /Solo un admin/);
          }
        });
      }
      for (const rol of ["anon", "service_role"] as const) {
        await comoUsuario(db, null, async () => {
          await rechaza(db, APROBAR, alAprobar(s), "42501", /permission denied for function/);
          await rechaza(db, RECHAZAR, alRechazar(s), "42501", /permission denied for function/);
        }, rol);
      }
      assert.deepEqual(await quedo(s), PENDIENTE);

      const propia = await nueva(adminA);
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, APROBAR, alAprobar(propia), "VC403", /tu propia verificacion/);
        await rechaza(db, RECHAZAR, alRechazar(propia), "VC403", /tu propia verificacion/);
      });
      assert.deepEqual(await quedo(propia), PENDIENTE);
    });

    await prueba("la solicitud tiene que existir y ser de esa persona", async () => {
      const s = await nueva(ana);
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, APROBAR, alAprobar({ ...s, dueno: beto }), "22023", /no pertenece/);
        await rechaza(db, APROBAR, alAprobar({ ...s, id: randomUUID() }), "P0002", /no encontrada/);
        await rechaza(db, RECHAZAR, alRechazar({ ...s, id: randomUUID() }), "P0002", /no encontrada/);
      });
      assert.deepEqual(await quedo(s), PENDIENTE);
    });

    await prueba("la comparacion no se puede llamar con una sesion", async () => {
      const s = await nueva(ana);
      for (const rol of ["authenticated", "anon", "service_role"] as const) {
        await comoUsuario(db, adminA, () => rechaza(db, "select vicino_guard.verificacion_con_estas_fotos($1, $2)",
          [s.id, JSON.stringify(s.fotos)], "42501", /permission denied/), rol);
      }
    });

    // -----------------------------------------------------------------------
    // Los permisos, despues de publicar la web
    // -----------------------------------------------------------------------
    const conAtomicas = async (quien: string) => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await comoUsuario(db, quien, async () => {
        await db.query("select public.approve_verification_atomic($1, $2)", [una.id, ana]);
        await db.query("select public.reject_verification_atomic($1, 'Foto borrosa')", [otra.id]);
      });
      assert.deepEqual([await quedo(una), await quedo(otra)], [APROBADA, RECHAZADA]);
    };
    await prueba("mientras no se apliquen los permisos, la web publicada sigue decidiendo", () => conAtomicas(adminA));

    await check("los permisos se niegan si faltan las funciones con fotos", async () => {
      await revertir(db, reversion(DECIDIR));
      const sinNada = await estado(db);
      assert.deepEqual(sinNada, antes);
      await assert.rejects(aplicar(db, migracion(PERMISOS)), /falta 20261226000200/);
      assert.deepEqual(await estado(db), sinNada);
      await aplicar(db, migracion(DECIDIR));
      assert.deepEqual(await estado(db), conDecidir);
    });

    await check("los permisos se aplican, se pueden repetir y solo quitan el de authenticated en las dos atomicas", async () => {
      await aplicar(db, migracion(PERMISOS));
      const despues = await estado(db);
      await aplicar(db, migracion(PERMISOS));
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.permisos, conDecidir.permisos);
      assert.deepEqual(despues.funciones, conDecidir.funciones.map((f) =>
        ATOMICAS.includes(f.firma) ? { ...f, permisos: f.permisos.replace("authenticated:EXECUTE ", "") } : f));
    });
    const conPermisos = await estado(db);

    await prueba("con los permisos puestos, un admin decide solo con las fotos", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await comoUsuario(db, adminA, async () => {
        await rechaza(db, "select public.approve_verification_atomic($1, $2)", [una.id, ana], "42501", /permission denied for function/);
        await rechaza(db, "select public.reject_verification_atomic($1, '')", [otra.id], "42501", /permission denied for function/);
      });
      assert.deepEqual([await quedo(una), await quedo(otra)], [PENDIENTE, PENDIENTE]);
      await aprobar(adminA, una);
      await rechazar(adminA, otra);
      assert.deepEqual([await quedo(una), await quedo(otra)], [APROBADA, RECHAZADA]);
    });

    // -----------------------------------------------------------------------
    // El regreso
    // -----------------------------------------------------------------------
    await check("el regreso va en orden: primero los permisos, luego las funciones", async () => {
      await assert.rejects(revertir(db, reversion(DECIDIR)), /deshaz antes 20261226000300/);
      assert.deepEqual(await estado(db), conPermisos);

      for (const _ of ["una vez", "otra vez"]) {
        await revertir(db, reversion(PERMISOS));
        assert.deepEqual(await estado(db), conDecidir);
      }
      await deshaciendo(db, () => conAtomicas(adminA));
      for (const _ of ["una vez", "otra vez"]) {
        await revertir(db, reversion(DECIDIR));
        assert.deepEqual(await estado(db), antes);
      }
      await aplicar(db, migracion(DECIDIR));
      await aplicar(db, migracion(PERMISOS));
      assert.deepEqual(await estado(db), conPermisos);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
