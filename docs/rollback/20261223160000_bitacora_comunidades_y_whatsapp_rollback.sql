-- Reversion de 20261223160000_bitacora_comunidades_y_whatsapp.
--
-- Vuelve a poner los cuerpos de antes, tal cual. Lo que ya se anoto se queda. Se detiene si
-- alguna de las cuatro cambio despues. Se puede repetir.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v record;
  v_cuerpo text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.verificar_comunidad_organizador(uuid,boolean)',
       '21dad64e183e1ab4c1f6a0fe5bc4bcb1', '55617fb4521805f775a3cc215257d583'),
      ('public.conectar_canal_whatsapp(uuid,text,text,text)',
       'f79e3cd707ed6dbcec793d0d822809b4', '968ba03723f2d5c6d581e9e64839aa88'),
      ('public.cambiar_estado_canal_whatsapp(uuid,boolean)',
       '2598d4b3c9283ea30918e6d3aee23210', 'eb4ed1e5d1c0de0b94d0d8eda6d66a65'),
      ('public.eliminar_canal_whatsapp(uuid)',
       '17a5aff2cc8131bdb28a45c090f6af92', 'ba3095c9f3bdce09a03d82ee043b834a')
    ) AS t (firma, vigente, nueva)
  LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
      FROM pg_proc p
     WHERE p.oid = to_regprocedure(v.firma);
    IF v_cuerpo IS DISTINCT FROM v.vigente AND v_cuerpo IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION '% no es la conocida (%): cambio despues, revisala a mano',
        v.firma, coalesce(v_cuerpo, 'no existe');
    END IF;
  END LOOP;
END
$preflight$;

create or replace function public.verificar_comunidad_organizador(p_community_id uuid, p_verificar boolean)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
DECLARE
  v_viewer UUID;
  v_id     UUID;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF public.has_role(v_viewer, 'admin'::public.app_role) IS NOT TRUE THEN
    RAISE EXCEPTION 'Solo un admin de VICINO puede verificar comunidades.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_verificar IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.communities c
     SET organizador_id             = CASE WHEN p_verificar THEN c.owner_id END,
         organizador_verificado_at  = CASE WHEN p_verificar THEN now() END,
         organizador_verificado_por = CASE WHEN p_verificar THEN v_viewer END
   WHERE c.id = p_community_id
     AND (NOT p_verificar OR c.owner_id IS NOT NULL)
  RETURNING c.id INTO v_id;

  IF v_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.communities c WHERE c.id = p_community_id) THEN
      RAISE EXCEPTION 'Esa comunidad no tiene dueno.' USING ERRCODE = '22023';
    END IF;
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('verificada', p_verificar);
END;
$function$;

CREATE OR REPLACE FUNCTION public.conectar_canal_whatsapp(
  p_negocio_id      UUID,
  p_phone_number_id TEXT,
  p_waba_id         TEXT,
  p_numero_mostrado TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_phone   TEXT := NULLIF(regexp_replace(coalesce(p_phone_number_id, ''), '[^0-9]', '', 'g'), '');
  v_waba    TEXT := NULLIF(regexp_replace(coalesce(p_waba_id, ''), '[^0-9]', '', 'g'), '');
  v_numero  TEXT := NULLIF(btrim(p_numero_mostrado), '');
  v_dueno   UUID;
  v_canal   UUID;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION E'Solo un administrador puede conectar n\u00fameros.' USING ERRCODE = '42501';
  END IF;

  IF p_negocio_id IS NULL THEN
    RAISE EXCEPTION 'Falta el negocio.' USING ERRCODE = '22023';
  END IF;

  IF v_phone IS NULL OR v_phone !~ '^[0-9]{5,32}$' THEN
    RAISE EXCEPTION E'El Phone number ID debe ser el n\u00famero que muestra Meta en API Setup (solo d\u00edgitos).'
      USING ERRCODE = '22023';
  END IF;

  IF v_waba IS NULL OR v_waba !~ '^[0-9]{5,32}$' THEN
    RAISE EXCEPTION E'El WhatsApp Business Account ID debe ser el n\u00famero que muestra Meta (solo d\u00edgitos).'
      USING ERRCODE = '22023';
  END IF;

  IF v_numero IS NOT NULL AND v_numero !~ '^\+?[0-9][0-9 ()-]{5,23}$' THEN
    RAISE EXCEPTION E'El n\u00famero mostrado solo admite d\u00edgitos, espacios, par\u00e9ntesis, guiones y un + inicial.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_negocio_id AND es_vendedor IS TRUE) THEN
    RAISE EXCEPTION 'Ese perfil no existe o no tiene el modo vendedor activo.' USING ERRCODE = '22023';
  END IF;

  SELECT negocio_id INTO v_dueno FROM public.canales_whatsapp WHERE phone_number_id = v_phone;
  IF FOUND AND v_dueno <> p_negocio_id THEN
    RAISE EXCEPTION E'Ese n\u00famero ya est\u00e1 conectado a otro negocio.' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (SELECT 1 FROM public.canales_whatsapp WHERE negocio_id = p_negocio_id AND phone_number_id <> v_phone) THEN
    RAISE EXCEPTION E'Ese negocio ya tiene otro n\u00famero conectado.' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.canales_whatsapp (negocio_id, phone_number_id, waba_id, numero_mostrado, estado, conectado_por)
  VALUES (p_negocio_id, v_phone, v_waba, v_numero, 'activo', v_uid)
  ON CONFLICT (phone_number_id) DO UPDATE
     SET waba_id         = EXCLUDED.waba_id,
         numero_mostrado = EXCLUDED.numero_mostrado,
         conectado_por   = EXCLUDED.conectado_por,
         updated_at      = now()
  RETURNING id INTO v_canal;

  RETURN v_canal;
END;
$$;

CREATE OR REPLACE FUNCTION public.cambiar_estado_canal_whatsapp(
  p_canal_id UUID,
  p_activo   BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION E'Solo un administrador puede pausar o reactivar n\u00fameros.' USING ERRCODE = '42501';
  END IF;

  IF p_canal_id IS NULL OR p_activo IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.canales_whatsapp
     SET estado = CASE WHEN p_activo THEN 'activo' ELSE 'pausado' END,
         updated_at = now()
   WHERE id = p_canal_id;

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.eliminar_canal_whatsapp(p_canal_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION E'Solo un administrador puede desconectar n\u00fameros.' USING ERRCODE = '42501';
  END IF;

  IF p_canal_id IS NULL THEN
    RAISE EXCEPTION 'Falta el canal.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.canales_whatsapp WHERE id = p_canal_id;

  RETURN FOUND;
END;
$$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261223160000';

COMMIT;
