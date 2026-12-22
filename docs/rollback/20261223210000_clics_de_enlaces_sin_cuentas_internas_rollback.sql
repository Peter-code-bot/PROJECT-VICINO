-- Reversion de 20261223210000_clics_de_enlaces_sin_cuentas_internas.sql
--
-- Vuelve a la funcion de 20261108230000, que cuenta los toques de cualquier cuenta con sesion, y
-- borra la version del ledger. No toca los toques anotados.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transaccion.
-- Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.registrar_clic_enlace_negocio(
  p_vendedor_id UUID,
  p_canal       TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_tiene BOOLEAN;
  v_ultimo_minuto INTEGER;
  v_ultima_hora   INTEGER;
BEGIN
  IF p_vendedor_id IS NULL
     OR p_canal IS NULL
     OR p_canal NOT IN (
       'instagram', 'whatsapp', 'google_maps', 'google_resenas',
       'facebook', 'messenger', 'tiktok', 'youtube', 'x', 'linkedin', 'threads', 'pinterest', 'telegram'
     ) THEN
    RAISE EXCEPTION 'Canal invalido.' USING ERRCODE = '22023';
  END IF;

  -- El dueno probando sus enlaces no es trafico.
  IF v_uid IS NOT NULL AND v_uid = p_vendedor_id THEN
    RETURN FALSE;
  END IF;

  SELECT CASE p_canal
           WHEN 'instagram'      THEN instagram_usuario  IS NOT NULL
           WHEN 'whatsapp'       THEN whatsapp_numero    IS NOT NULL
           WHEN 'google_maps'    THEN google_maps_url    IS NOT NULL
           WHEN 'google_resenas' THEN google_resenas_url IS NOT NULL
           WHEN 'facebook'       THEN facebook_ruta      IS NOT NULL
           WHEN 'messenger'      THEN facebook_messenger IS TRUE AND facebook_ruta IS NOT NULL
           WHEN 'tiktok'         THEN tiktok_usuario     IS NOT NULL
           WHEN 'youtube'        THEN youtube_ruta       IS NOT NULL
           WHEN 'x'              THEN x_usuario          IS NOT NULL
           WHEN 'linkedin'       THEN linkedin_ruta      IS NOT NULL
           WHEN 'threads'        THEN threads_usuario    IS NOT NULL
           WHEN 'pinterest'      THEN pinterest_usuario  IS NOT NULL
           WHEN 'telegram'       THEN telegram_usuario   IS NOT NULL
           ELSE FALSE
         END
    INTO v_tiene
    FROM public.profiles
   WHERE id = p_vendedor_id
     AND es_vendedor IS TRUE
     AND is_hidden = FALSE;

  IF NOT COALESCE(v_tiene, FALSE) THEN
    RETURN FALSE;
  END IF;

  -- Un lock por negocio para que llamadas concurrentes no se salten el tope.
  PERFORM pg_advisory_xact_lock(hashtext('clics_enlaces_negocio:' || p_vendedor_id::text));

  SELECT count(*) INTO v_ultimo_minuto
    FROM public.clics_enlaces_negocio
   WHERE vendedor_id = p_vendedor_id
     AND created_at > now() - interval '1 minute';

  IF v_ultimo_minuto >= 20 THEN
    RETURN FALSE;
  END IF;

  SELECT count(*) INTO v_ultima_hora
    FROM public.clics_enlaces_negocio
   WHERE created_at > now() - interval '1 hour';

  IF v_ultima_hora >= 5000 THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public.clics_enlaces_negocio (vendedor_id, canal, con_sesion)
  VALUES (p_vendedor_id, p_canal, v_uid IS NOT NULL);

  RETURN TRUE;
END;
$$;

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261223210000';

COMMIT;
