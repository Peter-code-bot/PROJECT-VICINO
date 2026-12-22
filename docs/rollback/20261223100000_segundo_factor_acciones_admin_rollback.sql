-- Reversion de 20261223100000_segundo_factor_acciones_admin.
--
-- La base deja de pedir el segundo factor para suspender o restaurar cuentas,
-- registrar denuncias y resolver disputas. La app publicada lo sigue pidiendo en
-- sus acciones: para volver atras del todo hay que publicar tambien la version
-- anterior.
--
-- No toca filas y se puede repetir. Se detiene si resolve_dispute_admin no es la
-- que dejo la migracion ni la de antes, para no pisar un cambio posterior.

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_cuerpo
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.resolve_dispute_admin(uuid, public.dispute_status, text)');
  -- La que dejo la migracion, o la de antes si esto ya se corrio.
  IF v_cuerpo IS NULL
     OR v_cuerpo NOT IN ('55f8027edb56afebae100333d1f3848e', '791c987b323fb6e27e9c5fee28520575') THEN
    RAISE EXCEPTION 'resolve_dispute_admin cambio despues de la migracion (%): revierte a mano desde su cuerpo vivo',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

DROP TRIGGER IF EXISTS aa_exigir_segundo_factor ON public.profiles;
DROP TRIGGER IF EXISTS aa_exigir_segundo_factor ON public.critical_reports;
DROP POLICY IF EXISTS critical_reports_alta_con_segundo_factor ON public.critical_reports;
DROP FUNCTION IF EXISTS vicino_guard.exigir_segundo_factor();

-- El cuerpo que habia antes (md5 791c987b323fb6e27e9c5fee28520575 sin retornos de carro).
CREATE OR REPLACE FUNCTION public.resolve_dispute_admin(
  p_dispute_id uuid,
  p_decision public.dispute_status,
  p_nota text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_updated_id UUID;
  v_actor UUID := auth.uid();
BEGIN
  IF NOT has_role(v_actor, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'forbidden: admin role required';
  END IF;

  IF p_decision NOT IN ('resolved_buyer', 'resolved_seller', 'closed') THEN
    RAISE EXCEPTION 'invalid decision: %', p_decision;
  END IF;

  UPDATE disputes
  SET status      = p_decision,
      resolucion  = NULLIF(p_nota, ''),
      admin_id    = v_actor,
      resolved_at = now()
  WHERE id = p_dispute_id
    AND status IN ('open', 'under_review')
  RETURNING id INTO v_updated_id;

  IF v_updated_id IS NULL THEN
    RAISE EXCEPTION 'dispute not found or already resolved' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata)
  VALUES (
    v_actor,
    'resolve_dispute',
    'dispute',
    p_dispute_id::text,
    jsonb_build_object('decision', p_decision::text, 'nota', p_nota)
  );

  RETURN v_updated_id;
END;
$function$;
