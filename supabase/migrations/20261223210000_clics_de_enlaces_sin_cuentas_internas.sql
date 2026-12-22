-- Los toques en los enlaces de un negocio ya no cuentan a las cuentas internas ni a quien se opuso.
--
-- registrar_clic_enlace_negocio anota cada toque sin decir de quien es (20261108120000), asi que
-- despues ya no se puede separar. Si alguien del equipo revisa cinco tiendas, esos cinco toques
-- salen en el panel de cada una y en los enlaces externos de Estadisticas. Pasa lo mismo con quien
-- pidio no salir en estadisticas. Por eso se decide al anotar:
--
--   * Con la sesion de una cuenta interna, o de quien se opuso, el toque no se guarda.
--   * Por la app, la respuesta es la misma que con cualquier otra cuenta. Lo que no se guarda no gasta
--     el tope de 20 por minuto: es lo unico que cambia, y solo para quien toca.
--   * Sigue sin guardarse quien toco. Lo ya anotado se queda, y caduca a los 90 dias como siempre.
--
-- El resto del cuerpo es el de 20261108230000. Si el vivo es otro, no se aplica nada.
-- Orden con la app: da igual, la llama igual que antes.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261223210000_clics_de_enlaces_sin_cuentas_internas_rollback.sql
-- Prueba: scripts/test-clics-de-enlaces-sin-internas-sql.ts

SET LOCAL lock_timeout = '5s';

DO $guardia$
BEGIN
  -- El cuerpo revisado, o el que deja esta misma migracion.
  IF coalesce((SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_catalog.pg_proc p
                WHERE p.oid = to_regprocedure('public.registrar_clic_enlace_negocio(uuid,text)')), '')
     NOT IN ('9b431b90d4194a3a5c1beca7971dd8c8', 'aef5ffaf5b3deb0fced3b4893f2a0ff1') THEN
    RAISE EXCEPTION 'El cuerpo vivo de registrar_clic_enlace_negocio no es el revisado';
  END IF;
END
$guardia$;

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

  -- Una cuenta interna o que se opuso a las estadisticas no cuenta. Recibe la misma respuesta que
  -- cualquiera: que una cuenta sea interna no se dice.
  INSERT INTO public.clics_enlaces_negocio (vendedor_id, canal, con_sesion)
  SELECT p_vendedor_id, p_canal, v_uid IS NOT NULL
   WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_internas i WHERE i.user_id = v_uid)
     AND NOT EXISTS (SELECT 1 FROM actividad_panel_privada.interacciones_exclusiones e WHERE e.usuario_id = v_uid);

  RETURN TRUE;
END;
$$;
