import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const migrations = path.resolve(__dirname, "../supabase/migrations");
const source = (file: string) => readFileSync(path.join(migrations, file), "utf8");

function definition(sql: string, name: string, delimiter: string) {
  const start = sql.search(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`));
  assert.notEqual(start, -1);
  const end = sql.indexOf(`${delimiter};`, start);
  assert.notEqual(end, -1);
  return sql.slice(start, end + delimiter.length + 1);
}

const profileId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
const signupId = "00000000-0000-4000-8000-000000000003";
const links = [
  "instagram_usuario", "whatsapp_numero", "google_maps_url", "google_resenas_url", "facebook_ruta", "tiktok_usuario",
  "youtube_ruta", "x_usuario", "linkedin_ruta", "threads_usuario", "pinterest_usuario", "telegram_usuario",
];

/** Lo que una migración puede cambiar: funciones, permisos, políticas, disparadores y tablas. */
async function estado(db: PGlite): Promise<string[]> {
  const { rows } = await db.query<{ x: string }>(`
    SELECT 'funcion ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid) || ' ' || coalesce((
             SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, ',' ORDER BY a.grantee::regrole::text)
               FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a), '') AS x
      FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'vicino_private'::regnamespace)
    UNION ALL SELECT 'politica ' || schemaname || '.' || tablename || ' ' || policyname || ' ' || cmd || ' ' || roles::text || ' '
             || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies
    UNION ALL SELECT 'disparador ' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'tabla ' || oid::regclass::text || ' ' || coalesce(relacl::text, '') FROM pg_class
             WHERE relkind = 'r' AND relnamespace IN ('public'::regnamespace, 'vicino_private'::regnamespace)
    UNION ALL SELECT 'columna ' || attrelid::regclass::text || '.' || attname || ' ' || attacl::text FROM pg_attribute WHERE attacl IS NOT NULL
             AND attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)
    ORDER BY 1`);
  return rows.map(({ x }) => x);
}

async function main() {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      -- Lo que Supabase da por defecto a una función nueva de public.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS 'SELECT NULLIF(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
      CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
      ALTER TABLE auth.users ENABLE ROW LEVEL SECURITY;
      CREATE SCHEMA storage;
      CREATE TABLE storage.objects (bucket_id text, owner_id text, name text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE FUNCTION storage.foldername(p_name text) RETURNS text[] LANGUAGE sql IMMUTABLE
      AS $$ SELECT (string_to_array(p_name, '/'))[1:cardinality(string_to_array(p_name, '/')) - 1] $$;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY, email text, nombre text NOT NULL, bio text, foto text, ubicacion text,
        display_name text, telefono text, fcm_token text,
        es_vendedor boolean NOT NULL DEFAULT false, seller_type text, nombre_negocio text,
        descripcion_negocio text, metodos_pago_aceptados text, username text,
        whatsapp_numero text, instagram_usuario text, google_maps_url text, google_resenas_url text,
        facebook_ruta text, facebook_messenger boolean NOT NULL DEFAULT false,
        tiktok_usuario text, youtube_ruta text, x_usuario text, linkedin_ruta text,
        threads_usuario text, pinterest_usuario text, telegram_usuario text,
        seller_visibility_confirmed_at timestamptz, seller_visibility_version text,
        has_seen_onboarding boolean DEFAULT false, categoria_negocio text, alta_vendedor_paso text
      );
      ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
      GRANT INSERT (id, nombre, es_vendedor) ON public.profiles TO authenticated;
      CREATE TABLE public.products_services (creador_id uuid, estatus text);
      ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;
      CREATE TABLE public.categories (slug text PRIMARY KEY, activo boolean NOT NULL);
      ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
      INSERT INTO public.categories VALUES ('comida', true);
      CREATE TABLE public.legal_documents (documento text, version text, vigente_desde timestamptz, publicado_en timestamptz);
      ALTER TABLE public.legal_documents ENABLE ROW LEVEL SECURITY;
      INSERT INTO public.legal_documents VALUES ('terminos', '1.1', now(), now()), ('privacidad', '2.2', now(), now());
      CREATE TABLE public.legal_acceptances (
        user_id uuid, documento text, version text, modo text, confirmacion_en timestamptz,
        confirmacion_tipo text, confirmacion_origen text, confirmacion_evidencia text,
        PRIMARY KEY (user_id, documento, version)
      );
      ALTER TABLE public.legal_acceptances ENABLE ROW LEVEL SECURITY;
    `);
    const original = definition(source("20260826390000_argumentos_opcionales_para_que_el_codegen_diga_la_verdad.sql"),
      "update_profile_and_pause_products", "$function$");
    await db.exec(original.replace("public.update_profile_and_pause_products(", "public.update_profile_and_pause_products_internal("));
    const confirmations = source("20261011120000_confirmacion_cuenta_y_checkpoint.sql");
    for (const name of ["estado_confirmacion_legal", "exigir_confirmacion_legal", "confirmar_documentos_cuenta", "guard_seller_confirmation",
      "activar_modo_vendedor", "update_profile_and_pause_products"]) {
      await db.exec(definition(confirmations, name, "$$"));
    }
    await db.exec(`
      CREATE TRIGGER profiles_seller_confirmation BEFORE UPDATE ON public.profiles
        FOR EACH ROW EXECUTE FUNCTION public.guard_seller_confirmation();
      REVOKE ALL ON FUNCTION public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text) FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text) TO authenticated;
    `);
    await db.exec(definition(source("20261108230000_mas_redes_del_negocio.sql"), "guardar_enlaces_negocio", "$$"));
    const handles = source("20261010120000_onboarding_por_dato_y_usuario.sql");
    for (const [name, delimiter] of [["username_validation_status", "$policy$"], ["set_username", "$username$"],
      ["consultar_usuarios_onboarding", "$lookup$"]]) {
      await db.exec(definition(handles, name, delimiter));
    }
    const permisosDelId = handles.match(/^(?:REVOKE ALL|GRANT EXECUTE) ON FUNCTION public\.(?:set_username|consultar_usuarios_onboarding)\(.*;$/gm) ?? [];
    assert.equal(permisosDelId.length, 4);
    await db.exec(permisosDelId.join("\n"));
    // Aplicar los antecedentes reales de master que comparten estas funciones
    // y privilegios antes de la migración nueva.
    await db.exec(source("20260714000001_fix_handle_new_user_fail_loudly.sql"));
    await db.exec(`CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
        FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
      CREATE POLICY "Allow trigger insert profiles" ON public.profiles FOR INSERT TO authenticated
        WITH CHECK (auth.uid() = id);`);
    await db.exec(source("20261214014119_el_cliente_no_crea_perfiles.sql"));
    await db.exec(source("20261221182000_perfiles_topes_de_largo.sql"));
    // Las dos últimas piezas de antes: la lectura de avatares y el esquema privado, que ya existían.
    const lecturas = source("20261206234923_review_media_y_avatars_sin_listado.sql");
    const lectura = lecturas.indexOf('CREATE POLICY "avatar_read"');
    await db.exec(lecturas.slice(lectura, lecturas.indexOf(");", lecturas.indexOf("USING", lectura)) + 2));
    await db.exec("CREATE SCHEMA vicino_private; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY)");
    const antes = await estado(db);

    const integration = source("20261230006000_editar_perfil_parcial.sql");
    const regreso = readFileSync(path.join(migrations, "../../docs/rollback/20261230006000_editar_perfil_parcial_rollback.sql"), "utf8");
    const seDetiene = async (motivo: RegExp) => {
      await assert.rejects(db.exec(regreso), motivo);
      await db.exec("ROLLBACK");
    };
    // Aplicar, regresar dos veces y volver a aplicar: cada estado sale igual que la primera vez.
    await db.exec(integration);
    const despues = await estado(db);
    assert.notDeepEqual(despues, antes);
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261221182000'), ('20261230006000')");
    for (let vez = 0; vez < 2; vez++) {
      await db.exec(regreso);
      assert.deepEqual(await estado(db), antes);
    }
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "20261221182000" }]);
    await db.exec(integration);
    assert.deepEqual(await estado(db), despues);
    // Con una versión posterior de cualquiera de sus funciones, o con el ID a medias, no deshace nada.
    for (const firma of ["public.guardar_edicion_perfil(jsonb)", "public.handle_new_user()", "public.set_username(text)",
      "vicino_private.set_username(text)", "vicino_private.validar_foto_perfil()"]) {
      const { rows } = await db.query<{ d: string }>("SELECT pg_get_functiondef($1::regprocedure) AS d", [firma]);
      const viva = rows[0]?.d ?? "";
      await db.exec(viva.replace(/\nBEGIN\r?\n/, "\nBEGIN\n  -- Otra versión.\n"));
      await seDetiene(/FRENO: \S+ no es la de 20261230006000/);
      await db.exec(viva);
    }
    await db.exec("ALTER FUNCTION vicino_private.set_username(text) RENAME TO guardada");
    await seDetiene(/a medias/);
    await db.exec("ALTER FUNCTION vicino_private.guardada(text) RENAME TO set_username");
    assert.deepEqual(await estado(db), despues);

    await db.exec(`
      INSERT INTO auth.users VALUES ('${signupId}', 'soy-nuevo@example.test', '{"name":"Nuevo"}', '{"provider":"email"}');
      INSERT INTO public.profiles (id,nombre,bio,ubicacion,es_vendedor,seller_type,nombre_negocio,metodos_pago_aceptados,facebook_ruta,facebook_messenger,username,has_seen_onboarding)
      VALUES ('${profileId}','Ana','Bio original','Puebla',true,'business','Tienda Ana','Efectivo','tienda.ana',true,'Ana_2026',true),
             ('${otherId}','Pedro',null,null,false,'casual',null,null,null,false,'Pedro_2026',true);
      UPDATE public.profiles SET ${links.map((field) => `${field} = 'tienda.ana'`).join(", ")} WHERE id = '${profileId}';
      INSERT INTO public.products_services VALUES ('${profileId}','disponible'), ('${otherId}','disponible');
    `);

    async function asUser<T>(id: string, run: () => Promise<T>) {
      await db.exec("SET ROLE authenticated");
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id]);
      try {
        return await run();
      } finally {
        await db.exec("RESET ROLE; RESET request.jwt.claim.sub");
      }
    }
    function edit(patch: Record<string, string | boolean | null>, id = profileId) {
      return asUser(id, () => db.query("SELECT public.guardar_edicion_perfil($1::jsonb)", [JSON.stringify(patch)]));
    }
    function legacy(seller: boolean, id = profileId, caller = id) {
      return asUser(caller, () => db.query(
        "SELECT public.update_profile_and_pause_products(p_user_id => $1, p_nombre => 'Ana Jiménez', p_es_vendedor => $2) AS value",
        [id, seller],
      ));
    }
    async function profile(id = profileId) {
      const { rows } = await db.query<Record<string, unknown>>("SELECT * FROM public.profiles WHERE id = $1", [id]);
      return rows[0];
    }
    async function states(id = profileId) {
      const { rows } = await db.query("SELECT estatus FROM public.products_services WHERE creador_id = $1", [id]);
      return rows;
    }
    async function visibility(id: string) {
      const { rows } = await asUser(id, () => db.query<{ confirmed: boolean }>(
        "SELECT public.tiene_confirmacion_visibilidad_vendedor() AS confirmed",
      ));
      return rows[0]?.confirmed;
    }

    const access = await db.query("SELECT has_function_privilege('anon','public.guardar_edicion_perfil(jsonb)','EXECUTE') AS anon");
    assert.deepEqual(access.rows, [{ anon: false }]);
    await assert.rejects(db.query("SELECT public.guardar_edicion_perfil('{\"bio\":\"sin sesión\"}')"), /iniciar sesión/);
    await assert.rejects(edit({ apodo: "dato desconocido" }), /formato/);

    await edit({ nombre: "Ana Jiménez" });
    await edit({ ubicacion: null });
    assert.match(JSON.stringify(await profile()), /Ana Jiménez/);
    assert.deepEqual((await db.query("SELECT bio, ubicacion, nombre_negocio, username FROM public.profiles WHERE id = $1", [profileId])).rows,
      [{ bio: "Bio original", ubicacion: null, nombre_negocio: "Tienda Ana", username: "Ana_2026" }]);
    assert.deepEqual((await db.query("SELECT nombre FROM public.profiles WHERE id = $1", [otherId])).rows, [{ nombre: "Pedro" }]);

    // El contrato histórico sigue acotado al titular y solo es ejecutable por autenticados.
    const sellerAccess = await db.query(`SELECT
      has_function_privilege('anon','public.tiene_confirmacion_visibilidad_vendedor()','EXECUTE') AS anon_visibility,
      has_function_privilege('authenticated','public.tiene_confirmacion_visibilidad_vendedor()','EXECUTE') AS authenticated_visibility,
      has_column_privilege('authenticated','public.profiles','seller_visibility_confirmed_at','SELECT') AS consent_date,
      has_column_privilege('authenticated','public.profiles','es_vendedor','INSERT') AS insert_seller,
      has_column_privilege('authenticated','public.profiles','nombre','INSERT') AS insert_name,
      has_function_privilege('anon','public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text)','EXECUTE') AS anon_legacy`);
    assert.deepEqual(sellerAccess.rows, [{ anon_visibility: false, authenticated_visibility: true, consent_date: false,
      insert_seller: false, insert_name: false, anon_legacy: false }]);
    assert.deepEqual((await db.query("SELECT nombre, es_vendedor FROM public.profiles WHERE id = $1", [signupId])).rows,
      [{ nombre: "Nuevo", es_vendedor: false }]);
    await assert.rejects(legacy(false, profileId, otherId), /No autorizado/);

    // Una cuenta histórica activa puede apagar el modo sin evidencia previa ni documentos confirmados.
    assert.equal(await visibility(profileId), false);
    await db.exec("ALTER TABLE public.profiles ADD CONSTRAINT qa_keep_facebook CHECK (nombre <> 'Ana Jiménez' OR facebook_ruta IS NOT NULL)");
    const before = await profile();
    await assert.rejects(legacy(false), /qa_keep_facebook/);
    await assert.rejects(edit({ es_vendedor: false }), /qa_keep_facebook/);
    assert.deepEqual(await profile(), before);
    assert.deepEqual(await states(), [{ estatus: "disponible" }]);
    await db.exec("ALTER TABLE public.profiles DROP CONSTRAINT qa_keep_facebook");

    const historicalResult = await legacy(false);
    assert.deepEqual(historicalResult.rows, [{ value: { profile_updated: true, products_paused: 1 } }]);
    const deactivated = await profile();
    for (const field of links) assert.equal(deactivated?.[field], null, field);
    assert.equal(deactivated?.facebook_messenger, false);
    assert.deepEqual(await states(otherId), [{ estatus: "disponible" }]);

    // La visibilidad requiere el alta oficial; editar el perfil no acepta el cambio sin evidencia.
    await assert.rejects(edit({ es_vendedor: true }), /Confirma los Términos/);
    await asUser(profileId, () => db.query("SELECT public.confirmar_documentos_cuenta('1.1','2.2',true,true)"));
    await db.query("UPDATE public.profiles SET seller_visibility_confirmed_at = now(), seller_visibility_version = 'vendedor-anterior' WHERE id = $1", [profileId]);
    assert.equal(await visibility(profileId), false);
    await assert.rejects(edit({ es_vendedor: true }), /Confirma la visibilidad/);
    await assert.rejects(legacy(true), /Confirma la visibilidad/);
    await asUser(profileId, () => db.query("SELECT public.activar_modo_vendedor('comida')"));
    assert.equal(await visibility(profileId), true);
    assert.equal(await visibility(otherId), false);

    // La confirmación vigente se conserva al apagar y sirve para reactivar desde Editar perfil.
    await edit({ es_vendedor: false });
    await edit({ es_vendedor: true });

    // Pasar a Casual oculta la identidad de tienda sin borrar sus datos ni pausar publicaciones.
    await edit({ seller_type: "business", nombre_negocio: "Tienda Ana", descripcion_negocio: "Pan del día" });
    await db.query("UPDATE public.products_services SET estatus = 'disponible' WHERE creador_id = $1", [profileId]);
    await edit({ seller_type: "casual" });
    assert.deepEqual((await db.query("SELECT es_vendedor, seller_type, nombre_negocio, descripcion_negocio FROM public.profiles WHERE id = $1", [profileId])).rows,
      [{ es_vendedor: true, seller_type: "casual", nombre_negocio: "Tienda Ana", descripcion_negocio: "Pan del día" }]);
    assert.deepEqual(await states(), [{ estatus: "disponible" }]);
    await edit({ seller_type: "business" });
    assert.deepEqual((await db.query("SELECT es_vendedor, seller_type, nombre_negocio, descripcion_negocio FROM public.profiles WHERE id = $1", [profileId])).rows,
      [{ es_vendedor: true, seller_type: "business", nombre_negocio: "Tienda Ana", descripcion_negocio: "Pan del día" }]);
    assert.deepEqual(await states(), [{ estatus: "disponible" }]);

    await db.query("UPDATE public.profiles SET facebook_ruta = 'tienda.ana', facebook_messenger = true WHERE id = $1", [profileId]);
    await edit({ es_vendedor: false });
    await edit({ es_vendedor: false });

    assert.deepEqual((await db.query("SELECT es_vendedor, seller_type, nombre_negocio, metodos_pago_aceptados, facebook_ruta, facebook_messenger FROM public.profiles WHERE id = $1", [profileId])).rows,
      [{ es_vendedor: false, seller_type: "casual", nombre_negocio: "Tienda Ana", metodos_pago_aceptados: "Efectivo", facebook_ruta: null, facebook_messenger: false }]);
    assert.deepEqual(await states(), [{ estatus: "pausado" }]);

    const idAccess = await db.query(`SELECT
      has_function_privilege('anon','public.set_username(text)','EXECUTE') AS anon_change,
      has_function_privilege('anon','public.consultar_usuarios_onboarding(text,text[])','EXECUTE') AS anon_lookup,
      has_function_privilege('authenticated','vicino_private.set_username(text)','EXECUTE') AS internal_change,
      has_table_privilege('authenticated','vicino_private.cuotas_id_perfil','UPDATE') AS quota_update`);
    assert.deepEqual(idAccess.rows, [{ anon_change: false, anon_lookup: false, internal_change: false, quota_update: false }]);
    async function setId(id: string, username: string) {
      const { rows } = await asUser(id, () => db.query<{ username: string }>(
        "SELECT public.set_username($1) AS username", [username],
      ));
      return rows[0]?.username;
    }
    async function checkId(id: string, username: string, suggestions: string[] = []) {
      const { rows } = await asUser(id, () => db.query<{ value: { status: string; suggestions: string[] } }>(
        "SELECT public.consultar_usuarios_onboarding($1, $2::text[]) AS value", [username, suggestions],
      ));
      return rows[0]?.value;
    }
    assert.equal(await setId(profileId, "Ana_2026"), "Ana_2026");
    await assert.rejects(setId(profileId, "PEDRO_2026"), { code: "23505" });
    for (let n = 1; n <= 5; n++) {
      assert.equal(await setId(profileId, `NUEVO_ID_${n}`), `nuevo_id_${n}`);
    }
    assert.equal(await setId(profileId, "NUEVO_ID_5"), "nuevo_id_5");
    await assert.rejects(setId(profileId, "nuevo_id_6"), { code: "PT429" });

    // Staging ya tiene la primera versión del RPC y sus cuotas. Simular que
    // la protección posterior de master reemplazó la política de avatares y
    // el trigger de alta, y comprobar que la migración posterior reconcilia
    // ambas versiones sin perder la cuota ni mover de nuevo el RPC interno.
    const internalBefore = await db.query("SELECT 'vicino_private.set_username(text)'::regprocedure::oid AS oid");
    const quotaBefore = await db.query("SELECT * FROM vicino_private.cuotas_id_perfil ORDER BY usuario_id, operacion");
    const topes = source("20261221182000_perfiles_topes_de_largo.sql");
    const signupStart = topes.indexOf("CREATE OR REPLACE FUNCTION public.handle_new_user()");
    const signupEnd = topes.indexOf("-- Verificacion:", signupStart);
    await db.exec(topes.slice(signupStart, signupEnd));
    await db.exec(`DROP POLICY avatar_read ON storage.objects;
      CREATE POLICY avatar_read ON storage.objects FOR SELECT TO authenticated USING (
        bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
      );`);
    await db.exec(integration);
    // Otro estado posible tras la versión de staging: la migración de topes
    // aún no consta. Rehacer ese estado con el rollback oficial y el alta
    // anterior real (huella comprobada), sin quitar los datos/RPC de staging.
    await db.exec(topes.slice(signupStart, signupEnd));
    await db.exec(readFileSync(path.join(migrations, "../../docs/rollback/20261221182000_perfiles_topes_de_largo_rollback.sql"), "utf8"));
    const altaPreliminar = definition(integration, "handle_new_user", "$$")
      .replace("left(COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''), 100)",
        "COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', '')")
      .replace(/      AND char_length\(NEW.raw_user_meta_data->>'avatar_url'\) <= 2048\r?\n/, "");
    await db.exec(altaPreliminar);
    assert.deepEqual((await db.query(`SELECT md5(btrim(regexp_replace(prosrc, '\\s+', ' ', 'g'))) AS huella
      FROM pg_proc WHERE oid = 'public.handle_new_user()'::regprocedure`)).rows, [{ huella: "0d326e0cfec96d4680b922c3b50ad0f6" }]);
    await assert.rejects(db.exec(topes), /handle_new_user\(\) no es la version/);
    await assert.rejects(db.exec(integration), /Faltan topes de 20261221182000/);
    await db.query("UPDATE profiles SET foto = 'https://photos.example.test/foto-historica.jpg' WHERE id = $1", [profileId]);
    // Reconciliación en una transacción: exclusivamente la función antigua,
    // sin el backfill histórico, luego topes originales y edición integrada.
    const historicalSignup = source("20260714000001_fix_handle_new_user_fail_loudly.sql");
    const oldStart = historicalSignup.indexOf("CREATE OR REPLACE FUNCTION handle_new_user()");
    const oldEnd = historicalSignup.indexOf("-- One-time backfill:", oldStart);
    await db.exec("BEGIN");
    try {
      await db.exec(historicalSignup.slice(oldStart, oldEnd));
      await db.exec(topes);
      await db.exec(integration);
      await db.exec("COMMIT");
    } catch (error) {
      await db.exec("ROLLBACK");
      throw error;
    }
    assert.equal((await profile())?.foto, "https://photos.example.test/foto-historica.jpg");
    assert.deepEqual((await db.query("SELECT 'vicino_private.set_username(text)'::regprocedure::oid AS oid")).rows, internalBefore.rows);
    assert.deepEqual((await db.query("SELECT * FROM vicino_private.cuotas_id_perfil ORDER BY usuario_id, operacion")).rows, quotaBefore.rows);
    await assert.rejects(setId(profileId, "nuevo_id_6"), { code: "PT429" });
    await db.query("INSERT INTO auth.users VALUES ($1, '', $2, $3)", [
      "00000000-0000-4000-8000-000000000004",
      JSON.stringify({ full_name: "A".repeat(200), avatar_url: "https://lh3.googleusercontent.com/" + "a".repeat(2100) }),
      JSON.stringify({ provider: "google" }),
    ]);
    assert.deepEqual((await db.query("SELECT char_length(nombre) AS largo, foto FROM profiles WHERE id = $1", ["00000000-0000-4000-8000-000000000004"])).rows,
      [{ largo: 100, foto: "" }]);
    assert.equal(await setId(otherId, "OTRO_ID"), "otro_id");

    const candidates = Array.from({ length: 30 }, (_, n) => `sugerencia_${n}`);
    for (let n = 1; n <= 15; n++) {
      const availability = await checkId(profileId, "otro_id", candidates);
      assert.equal(availability?.status, "taken");
      assert.equal(availability?.suggestions.length, 3);
    }
    await assert.rejects(checkId(profileId, "otro_id"), { code: "PT429" });
    assert.equal((await checkId(otherId, "nuevo_id_5"))?.status, "taken");
    await db.query("UPDATE vicino_private.cuotas_id_perfil SET desde = now() - interval '2 hours' WHERE usuario_id = $1", [profileId]);
    assert.equal(await setId(profileId, "nuevo_id_6"), "nuevo_id_6");
    assert.equal((await checkId(profileId, "ahora_disponible"))?.status, "available");

    // Regresar con la base en uso: nadie pierde un dato, lo de antes contesta y lo nuevo ya no está.
    const datos = async () => [await profile(), await profile(otherId), await states(), await states(otherId),
      (await db.query("SELECT * FROM public.legal_acceptances ORDER BY user_id, documento")).rows];
    const enUso = await datos();
    await db.exec(regreso);
    assert.deepEqual(await datos(), enUso);
    assert.deepEqual(await estado(db), antes);
    await assert.rejects(edit({ bio: "Otra" }), { code: "42883" });
    for (let n = 1; n <= 7; n++) assert.equal(await setId(profileId, `regreso_${n}`), `regreso_${n}`);
    assert.equal((await checkId(profileId, "otro_id"))?.status, "taken");
    await assert.rejects(legacy(true, otherId), /Confirma los Términos/);
    assert.deepEqual((await legacy(false)).rows, [{ value: { profile_updated: true, products_paused: 0 } }]);
    await db.query("INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000005', 'otra@example.test', '{\"name\":\"Otra\"}', '{\"provider\":\"email\"}')");
    assert.equal((await profile("00000000-0000-4000-8000-000000000005"))?.nombre, "Otra");
    await db.exec(integration);
    assert.deepEqual(await estado(db), despues);
    await edit({ bio: "De vuelta" });
    assert.equal((await profile())?.bio, "De vuelta");
    console.log("Edición de perfil SQL aprobada en PGlite: permisos, guardado parcial, vendedor, rollback, cuotas de ID, equivalencia con master y staging, y regreso.");
  } finally {
    await db.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
