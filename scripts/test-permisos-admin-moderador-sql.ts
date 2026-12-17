// PostgreSQL en WASM (PGlite); sin red, cuentas ni claves reales.
// Verifica Lote R1: supabase/migrations/20261215200000_permisos_admin_moderador_y_bitacora.sql
// y su reversion docs/rollback/20261215200000_permisos_admin_moderador_y_bitacora_rollback.sql.
//
//   corepack pnpm exec tsx scripts/test-permisos-admin-moderador-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const MIGRACION = "supabase/migrations/20261215200000_permisos_admin_moderador_y_bitacora.sql";
const ROLLBACK = "docs/rollback/20261215200000_permisos_admin_moderador_y_bitacora_rollback.sql";

const adminId = "00000000-0000-4000-8000-000000000001";
const modId = "00000000-0000-4000-8000-000000000002";
const userA = "00000000-0000-4000-8000-000000000003";
const userB = "00000000-0000-4000-8000-000000000004";
const chatPrivadoId = "10000000-0000-4000-8000-000000000010";
const chatReportadoId = "10000000-0000-4000-8000-000000000011";
const msgPrivadoId = "20000000-0000-4000-8000-000000000020";
const msgReportadoId = "20000000-0000-4000-8000-000000000021";
const msgNoReportadoChatBId = "20000000-0000-4000-8000-000000000022";
const productoId = "30000000-0000-4000-8000-000000000030";
const postId = "40000000-0000-4000-8000-000000000040";
const repProductoId = "50000000-0000-4000-8000-000000000050";
const repMsgId = "50000000-0000-4000-8000-000000000051";
const repUserId = "50000000-0000-4000-8000-000000000052";
const repBulkPost1Id = "50000000-0000-4000-8000-000000000053";
const repBulkPost2Id = "50000000-0000-4000-8000-000000000054";
const reviewId = "60000000-0000-4000-8000-000000000060";

const pathPrivado = `${chatPrivadoId}/${userA}/privada.webp`;
const pathReportado = `${chatReportadoId}/${userA}/denunciada.webp`;
const pathNormalChatB = `${chatReportadoId}/${userB}/sana.webp`;

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

const ESQUEMA_BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
    AS $$SELECT nullif(current_setting('request.jwt.claim.role', true), '')$$;

  CREATE SCHEMA storage;
  GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
  CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL, name text NOT NULL);
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  GRANT SELECT ON storage.objects TO authenticated;
  CREATE FUNCTION storage.foldername(p_name text) RETURNS text[] LANGUAGE sql IMMUTABLE
    AS $$SELECT string_to_array(p_name, '/')$$;

  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  CREATE TYPE public.report_target_type AS ENUM ('listing', 'user', 'message', 'review', 'community_post');
  CREATE TYPE public.report_status AS ENUM ('pending', 'reviewed', 'resolved', 'dismissed');
  CREATE TYPE public.report_reason AS ENUM ('spam', 'inappropriate_content', 'fraud_or_scam', 'harassment', 'fake_profile', 'illegal_product', 'copyright_violation', 'child_safety', 'other');
  CREATE TYPE public.listing_status AS ENUM ('disponible', 'pausado', 'vendido');

  CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), nombre text, is_hidden boolean NOT NULL DEFAULT false);
  CREATE TABLE public.user_roles (user_id uuid NOT NULL REFERENCES auth.users(id), role public.app_role NOT NULL, PRIMARY KEY (user_id, role));
  CREATE TABLE public.user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), blocker_id uuid NOT NULL, blocked_id uuid NOT NULL);
  CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL, titulo text, estatus public.listing_status NOT NULL DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
  CREATE TABLE public.reviews (id uuid PRIMARY KEY, reviewer_id uuid, reviewed_id uuid, product_id uuid, is_hidden boolean NOT NULL DEFAULT false, visible boolean NOT NULL DEFAULT true, reportada boolean NOT NULL DEFAULT false, anonymized_at timestamptz);
  CREATE TABLE public.chats (id uuid PRIMARY KEY, comprador_id uuid NOT NULL, vendedor_id uuid NOT NULL);
  CREATE TABLE public.messages (id uuid PRIMARY KEY, chat_id uuid NOT NULL REFERENCES public.chats(id), autor_id uuid NOT NULL, texto text NOT NULL, attachments jsonb DEFAULT '[]'::jsonb, is_hidden boolean NOT NULL DEFAULT false);
  CREATE TABLE public.communities (id uuid PRIMARY KEY, owner_id uuid);
  CREATE TABLE public.community_invites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creada_por uuid);
  CREATE TABLE public.community_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creado_por uuid, post_id uuid);
  CREATE TABLE public.community_event_rsvps (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, user_id uuid);
  CREATE TABLE public.community_members (community_id uuid NOT NULL, user_id uuid NOT NULL, role text NOT NULL DEFAULT 'member', joined_at timestamptz NOT NULL DEFAULT now(), left_at timestamptz);
  CREATE TABLE public.community_posts (id uuid PRIMARY KEY, author_id uuid NOT NULL, cuerpo text NOT NULL, is_hidden boolean NOT NULL DEFAULT false, parent_post_id uuid);
  CREATE TABLE public.community_post_likes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid, user_id uuid NOT NULL);
  CREATE TABLE public.community_join_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, resolved_by uuid);
  CREATE TABLE public.community_post_quota (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, tipo text);
  CREATE TABLE public.favorites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), usuario_id uuid NOT NULL);
  CREATE TABLE public.sale_confirmations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid, seller_id uuid);
  CREATE TABLE public.coupons (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendedor_id uuid);
  CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid, reported_id uuid);
  CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  CREATE TABLE public.seller_verification (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  CREATE TABLE public.trust_level_verification (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  CREATE TABLE public.bookings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), comprador_id uuid, vendedor_id uuid);
  CREATE TABLE public.service_availability (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), servicio_id uuid);
  CREATE TABLE public.product_variants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), producto_id uuid);
  CREATE TABLE public.media_assets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_type text, owner_id uuid);
  CREATE TABLE public.account_deletion_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deleted_user_id uuid NOT NULL, deleted_at timestamptz NOT NULL, summary jsonb NOT NULL);

  CREATE TABLE public.reports (
    id uuid PRIMARY KEY,
    reporter_id uuid NOT NULL,
    target_type public.report_target_type NOT NULL,
    target_id uuid NOT NULL,
    reason public.report_reason NOT NULL,
    description text,
    status public.report_status NOT NULL DEFAULT 'pending',
    reviewed_by uuid,
    reviewed_at timestamptz,
    resolution_notes text,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE public.audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid,
    action text NOT NULL,
    target_type text,
    target_id text,
    metadata jsonb DEFAULT '{}'::jsonb
  );
  ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role);
  $$;

  CREATE POLICY "admins_read_audit" ON public.audit_log FOR SELECT TO authenticated
    USING (public.has_role(auth.uid(), 'admin'::public.app_role));
  CREATE POLICY "admins_insert_audit" ON public.audit_log FOR INSERT TO authenticated
    WITH CHECK (public.has_role(auth.uid(), 'admin'::public.app_role));
  GRANT SELECT, INSERT ON public.audit_log TO authenticated;
  GRANT SELECT, UPDATE ON public.reports TO authenticated;

  CREATE FUNCTION public.block_audit_log_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'audit_log is immutable';
  END;
  $$;
  CREATE TRIGGER trg_audit_log_no_delete BEFORE DELETE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.block_audit_log_mutation();
  CREATE TRIGGER trg_audit_log_no_update BEFORE UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.block_audit_log_mutation();

  CREATE SCHEMA vicino_guard;
  CREATE FUNCTION vicino_guard.bloqueados_conmigo() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT '{}'::uuid[];
  $$;
  GRANT USAGE ON SCHEMA vicino_guard TO anon, authenticated;
  GRANT EXECUTE ON FUNCTION vicino_guard.bloqueados_conmigo() TO anon, authenticated;

  ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
  GRANT SELECT ON public.chats TO authenticated;
  GRANT SELECT ON public.messages TO authenticated;
  CREATE POLICY "block_aware_messages_select" ON public.messages FOR SELECT TO authenticated
    USING (
      public.has_role((select auth.uid()), 'admin'::public.app_role)
      OR public.has_role((select auth.uid()), 'moderator'::public.app_role)
      OR (
        EXISTS (
          SELECT 1 FROM public.chats
           WHERE chats.id = messages.chat_id
             AND (chats.comprador_id = (select auth.uid()) OR chats.vendedor_id = (select auth.uid()))
        )
        AND is_hidden = false
        AND NOT (autor_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]))
      )
    );

  CREATE POLICY "chat media: leer si soy del chat o modero" ON storage.objects FOR SELECT TO authenticated
    USING (
      bucket_id = 'chat-media'
      AND (
        EXISTS (
          SELECT 1 FROM public.chats c
           WHERE c.id::text = (storage.foldername(name))[1]
             AND ((SELECT auth.uid()) IN (c.comprador_id, c.vendedor_id))
        )
        OR public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
        OR public.has_role((SELECT auth.uid()), 'moderator'::public.app_role)
      )
    );

  CREATE FUNCTION public.comunidad_traspasa_mando(p_community_id uuid, p_user_id uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    UPDATE public.communities SET owner_id = NULL WHERE id = p_community_id AND owner_id = p_user_id;
  $$;

  INSERT INTO auth.users VALUES ('${adminId}'), ('${modId}'), ('${userA}'), ('${userB}');
  INSERT INTO public.profiles VALUES
    ('${adminId}', 'Admin', false),
    ('${modId}', 'Moderador', false),
    ('${userA}', 'User A', false),
    ('${userB}', 'User B', false);
  INSERT INTO public.user_roles VALUES ('${adminId}', 'admin'), ('${modId}', 'moderator');

  INSERT INTO public.products_services VALUES ('${productoId}', '${userA}', 'Producto reportado', 'disponible', false);
  INSERT INTO public.reviews (id, reviewer_id, reviewed_id, product_id, visible, reportada) VALUES ('${reviewId}', '${userB}', '${userA}', '${productoId}', true, true);
  INSERT INTO public.community_posts (id, author_id, cuerpo, is_hidden) VALUES ('${postId}', '${userA}', 'Post reportado', false);
  INSERT INTO public.chats VALUES ('${chatPrivadoId}', '${userA}', '${userB}'), ('${chatReportadoId}', '${userA}', '${userB}');
  INSERT INTO public.messages VALUES
    ('${msgPrivadoId}', '${chatPrivadoId}', '${userA}', 'Chat privado sin reporte', jsonb_build_array(jsonb_build_object('path', '${pathPrivado}', 'tipo', 'image')), false),
    ('${msgReportadoId}', '${chatReportadoId}', '${userA}', 'Mensaje reportado', jsonb_build_array(jsonb_build_object('path', '${pathReportado}', 'tipo', 'image')), false),
    ('${msgNoReportadoChatBId}', '${chatReportadoId}', '${userB}', 'Otro mensaje sano', jsonb_build_array(jsonb_build_object('path', '${pathNormalChatB}', 'tipo', 'image')), false);

  INSERT INTO storage.objects (bucket_id, name) VALUES
    ('chat-media', '${pathPrivado}'),
    ('chat-media', '${pathReportado}'),
    ('chat-media', '${pathNormalChatB}');

  INSERT INTO public.reports (id, reporter_id, target_type, target_id, reason, status) VALUES
    ('${repProductoId}', '${userB}', 'listing', '${productoId}', 'spam', 'pending'),
    ('${repMsgId}', '${userB}', 'message', '${msgReportadoId}', 'harassment', 'pending'),
    ('${repUserId}', '${userB}', 'user', '${userA}', 'fake_profile', 'pending'),
    ('${repBulkPost1Id}', '${userA}', 'community_post', '${postId}', 'spam', 'pending'),
    ('${repBulkPost2Id}', '${userB}', 'community_post', '${postId}', 'harassment', 'reviewed');
`;

async function main() {
  const db = new PGlite();
  const migracion = await readFile(path.join(root, MIGRACION), "utf8");
  const rollback = await readFile(path.join(root, ROLLBACK), "utf8");

  async function comoAuthenticated<T>(sub: string, fn: () => Promise<T>): Promise<T> {
    await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [sub]);
    await db.exec("SET ROLE authenticated");
    try {
      return await fn();
    } finally {
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
      await db.query("SELECT set_config('request.jwt.claim.role', '', false)");
    }
  }

  async function comoServiceRole<T>(fn: () => Promise<T>): Promise<T> {
    await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    await db.query("SELECT set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false)");
    await db.exec("SET ROLE service_role");
    try {
      return await fn();
    } finally {
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('request.jwt.claims', '', false)");
      await db.query("SELECT set_config('request.jwt.claim.role', '', false)");
    }
  }

  try {
    await db.exec(ESQUEMA_BASE);
    await db.exec(migracion);

    await check("migracion es idempotente y pasa DO $verify$", async () => {
      await db.exec(migracion);
    });

    await check("admin_set_user_role_secure escribe audit_log en grant/revoke y bloquea auto-retiro", async () => {
      await comoServiceRole(async () => {
        await db.query("SELECT public.admin_set_user_role_secure($1, $2, 'moderator', true)", [adminId, userA]);
        await db.query("SELECT public.admin_set_user_role_secure($1, $2, 'moderator', true)", [adminId, userA]); // idempotente: no duplica audit
        await db.query("SELECT public.admin_set_user_role_secure($1, $2, 'moderator', false)", [adminId, userA]);
        await assert.rejects(
          () => db.query("SELECT public.admin_set_user_role_secure($1, $2, 'admin', false)", [adminId, adminId]),
          (e: { code?: string }) => e.code === "22023",
        );
      });

      const { rows } = await db.query<{ action: string; target_id: string }>(
        "SELECT action, target_id FROM public.audit_log WHERE target_type = 'user_role' ORDER BY created_at ASC, id ASC",
      );
      assert.deepEqual(rows.map((r) => [r.action, r.target_id]), [
        ["grant_role", userA],
        ["revoke_role", userA],
      ]);
    });

    await check("moderator aislado en RLS: solo lee mensajes y chat-media de reportes activos", async () => {
      const modMsgs = await comoAuthenticated(modId, async () => {
        const { rows } = await db.query<{ id: string }>("SELECT id FROM public.messages ORDER BY id");
        return rows.map((r) => r.id);
      });
      assert.deepEqual(modMsgs, [msgReportadoId]);

      const modMedia = await comoAuthenticated(modId, async () => {
        const { rows } = await db.query<{ name: string }>("SELECT name FROM storage.objects ORDER BY name");
        return rows.map((r) => r.name);
      });
      assert.deepEqual(modMedia, [pathReportado]);

      const adminMsgs = await comoAuthenticated(adminId, async () => {
        const { rows } = await db.query<{ id: string }>("SELECT id FROM public.messages ORDER BY id");
        return rows.map((r) => r.id);
      });
      assert.equal(adminMsgs.length, 3);
    });

    await check("moderator bloqueado en INSERT directo a audit_log y en suspension de perfiles, pero si registra via RPCs atomicas", async () => {
      await comoAuthenticated(modId, async () => {
        await assert.rejects(
          () =>
            db.query(
              "INSERT INTO public.audit_log (actor_id, action, target_type, target_id) VALUES ($1, 'fake', 'report', $2)",
              [modId, repProductoId],
            ),
          (e: { code?: string }) => e.code === "42501",
        );

        await assert.rejects(
          () => db.query("SELECT public.moderate_set_content_hidden('profile', $1, true)", [userA]),
          (e: { code?: string }) => e.code === "42501",
        );

        await assert.rejects(
          () => db.query("SELECT public.moderate_resolve_report_atomic($1, 'resolved', true, 'intento')", [repUserId]),
          (e: { code?: string }) => e.code === "42501",
        );

        // Resolver producto con ocultado -> 2 filas audit_log atomicas (hide_listing + resolve_report)
        await db.query("SELECT public.moderate_resolve_report_atomic($1, 'resolved', true, 'Spam confirmado')", [
          repProductoId,
        ]);

        // Desestimar reporte de mensaje -> cambia status y revoca visibilidad RLS del moderador sobre ese mensaje/media
        await db.query("SELECT public.moderate_resolve_report_atomic($1, 'dismissed', false, 'Falsa alarma')", [
          repMsgId,
        ]);

        // Desestimar en masa reportes de community_post
        const { rows: bulk } = await db.query<{ n: number }>(
          "SELECT public.moderate_dismiss_reports_for_target_atomic('community_post', $1) AS n",
          [postId],
        );
        assert.equal(bulk[0]?.n, 2);
      });

      // El reporte de usuario no se resolvio tras el 42501
      const { rows: userRep } = await db.query<{ status: string }>(
        "SELECT status::text AS status FROM public.reports WHERE id = $1",
        [repUserId],
      );
      assert.equal(userRep[0]?.status, "pending");

      // Tras cerrar repMsgId, moderator vuelve a ver 0 mensajes y 0 adjuntos
      const modMsgsAfter = await comoAuthenticated(modId, async () => {
        const { rows } = await db.query<{ id: string }>("SELECT id FROM public.messages");
        return rows;
      });
      assert.equal(modMsgsAfter.length, 0);

      const modMediaAfter = await comoAuthenticated(modId, async () => {
        const { rows } = await db.query<{ name: string }>("SELECT name FROM storage.objects");
        return rows;
      });
      assert.equal(modMediaAfter.length, 0);

      // Verificamos bitacora del moderador completa (hide_listing y resolve_report comparten transaction_timestamp)
      const { rows: logsMod } = await db.query<{ action: string }>(
        "SELECT action FROM public.audit_log WHERE actor_id = $1",
        [modId],
      );
      assert.deepEqual(
        logsMod.map((r) => r.action).sort(),
        ["dismiss_report", "dismiss_reports_bulk", "hide_listing", "resolve_report"],
      );
    });

    await check("usuario normal sin rol admin/moderator recibe 42501 en las RPCs de moderacion", async () => {
      await comoAuthenticated(userA, async () => {
        await assert.rejects(
          () => db.query("SELECT public.moderate_resolve_report_atomic($1, 'dismissed', false, null)", [repUserId]),
          (e: { code?: string }) => e.code === "42501",
        );
        await assert.rejects(
          () => db.query("SELECT public.moderate_dismiss_reports_for_target_atomic('user', $1)", [userA]),
          (e: { code?: string }) => e.code === "42501",
        );
      });
    });

    await check("moderate_review exige rol admin (42501 a moderator), registra audit_log atomico y valida P0002", async () => {
      await comoAuthenticated(modId, async () => {
        await assert.rejects(
          () => db.query("SELECT public.moderate_review($1, false, false)", [reviewId]),
          (e: { code?: string }) => e.code === "42501",
        );
      });

      await comoAuthenticated(adminId, async () => {
        await db.query("SELECT public.moderate_review($1, false, false)", [reviewId]);
        await db.query("SELECT public.moderate_review($1, true, true)", [reviewId]);
        await assert.rejects(
          () => db.query("SELECT public.moderate_review($1, true, false)", ["99999999-9999-4000-8000-000000000099"]),
          (e: { code?: string }) => e.code === "P0002",
        );
      });

      const { rows: revState } = await db.query<{ visible: boolean; reportada: boolean }>(
        "SELECT visible, reportada FROM public.reviews WHERE id = $1",
        [reviewId],
      );
      assert.deepEqual(revState[0], { visible: true, reportada: false });

      const { rows: revLogs } = await db.query<{ action: string }>(
        "SELECT action FROM public.audit_log WHERE target_type = 'review' AND target_id = $1",
        [reviewId],
      );
      assert.deepEqual(revLogs.map((r) => r.action).sort(), ["approve_review", "hide_review"]);
    });

    await check("delete_user_data bloquea borrar al ultimo admin y permite borrar si hay un segundo admin", async () => {
      await comoServiceRole(async () => {
        await assert.rejects(
          () => db.query("SELECT public.delete_user_data($1)", [adminId]),
          (e: { code?: string; message?: string }) =>
            e.code === "22023" && /sole remaining admin/i.test(e.message ?? ""),
        );
      });

      // Perfil del admin sigue vivo
      const { rows: sigue } = await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM public.profiles WHERE id = $1",
        [adminId],
      );
      assert.equal(sigue[0]?.count, 1);

      await comoServiceRole(async () => {
        // Si existe un segundo admin (userB), borrar adminId si procede
        await db.query("SELECT public.admin_set_user_role_secure($1, $2, 'admin', true)", [adminId, userB]);
        await db.query("SELECT public.delete_user_data($1)", [adminId]);
      });

      const { rows: restante } = await db.query<{ user_id: string }>(
        "SELECT user_id FROM public.user_roles WHERE role = 'admin'",
      );
      assert.deepEqual(restante.map((r) => r.user_id), [userB]);
    });

    await check("delete_user_data conserva los 3 FOR UPDATE de 20261214120000 y su orden de candados", async () => {
      const { rows } = await db.query<{ def: string }>(
        "SELECT pg_get_functiondef(to_regprocedure('public.delete_user_data(uuid)')) AS def",
      );
      const def = rows[0]?.def ?? "";
      assert.equal(def.match(/\bFOR\s+UPDATE\b/gi)?.length, 3);
      assert.ok(def.indexOf("vicino:user_roles:admin") < def.indexOf("comunidad:membresia:"));
      assert.ok(def.indexOf("comunidad:membresia:") < def.indexOf("community_invites"));
    });

    await check("rollback restaura definiciones previas y retira funciones nuevas limpiamente", async () => {
      await db.exec(rollback);
      const { rows } = await db.query<{ exists_resolve: string | null }>(
        "SELECT to_regprocedure('public.moderate_resolve_report_atomic(uuid, text, boolean, text)')::text AS exists_resolve",
      );
      assert.equal(rows[0]?.exists_resolve, null);
    });
  } finally {
    await db.close();
  }

  console.log(`PASS ${checks}/${checks} lote R1 SQL: roles, RLS de moderador, bitacora y ultimo admin verificados.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
