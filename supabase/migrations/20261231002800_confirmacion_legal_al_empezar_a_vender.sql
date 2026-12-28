-- La confirmacion de los textos legales se pide a quien empieza a vender, no a quien ya vende y solo guarda su perfil.
--
-- Cuando cambian los Terminos o el Aviso, quien ya vende los confirma en su pantalla, como todos. Guardar su perfil ya no se
-- detiene por eso. Activar Modo Vendedor la sigue pidiendo, y darse de baja sigue sin pedirla.
--
-- Solo cambia esa condicion. Firma, permisos y lo demas quedan igual, y guardar_edicion_perfil() lo recibe porque la llama.
--
-- ORDEN CON LA WEB: da igual.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231002800_confirmacion_legal_al_empezar_a_vender_rollback.sql.
-- Prueba: scripts/test-textos-legales-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text)'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('048b62e1c44a0c79cbbe83bba71c9287', '4d8a1510c7ea66a996806345fab6582b') THEN
    RAISE EXCEPTION 'update_profile_and_pause_products: el cuerpo vivo no es el revisado (md5 %). No se aplica nada.', coalesce(v_md5, 'no esta');
  END IF;
END
$freno$;

CREATE OR REPLACE FUNCTION public.update_profile_and_pause_products(
  p_user_id uuid, p_nombre text, p_bio text DEFAULT NULL, p_foto text DEFAULT NULL,
  p_ubicacion text DEFAULT NULL, p_es_vendedor boolean DEFAULT NULL,
  p_seller_type text DEFAULT NULL, p_nombre_negocio text DEFAULT NULL,
  p_descripcion_negocio text DEFAULT NULL, p_metodos_pago_aceptados text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_resultado jsonb;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  -- Los textos legales se confirman al empezar a vender. Quien ya vende guarda su perfil, y cualquiera se da de baja, aunque tenga
  -- uno por confirmar.
  IF p_es_vendedor IS TRUE
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.es_vendedor) THEN
    PERFORM public.exigir_confirmacion_legal();
  END IF;

  v_resultado := public.update_profile_and_pause_products_internal(
    p_user_id, p_nombre, p_bio, p_foto, p_ubicacion, p_es_vendedor,
    p_seller_type, p_nombre_negocio, p_descripcion_negocio, p_metodos_pago_aceptados
  );

  IF p_es_vendedor IS FALSE THEN
    PERFORM public.guardar_enlaces_negocio('{
      "instagram_usuario": null, "whatsapp_numero": null,
      "google_maps_url": null, "google_resenas_url": null,
      "facebook_ruta": null, "facebook_messenger": false,
      "tiktok_usuario": null, "youtube_ruta": null, "x_usuario": null,
      "linkedin_ruta": null, "threads_usuario": null, "pinterest_usuario": null, "telegram_usuario": null
    }'::jsonb);
  END IF;

  RETURN v_resultado;
END;
$$;

-- Reemplazar conserva los permisos.
DO $verify$
DECLARE
  v_oid oid := to_regprocedure('public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text)');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid AND p.prosecdef
                    AND md5(replace(p.prosrc, chr(13), '')) = '4d8a1510c7ea66a996806345fab6582b' AND p.proconfig @> ARRAY['search_path=""'])
     OR has_function_privilege('anon', v_oid, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'update_profile_and_pause_products: no quedo como se esperaba';
  END IF;
END
$verify$;
