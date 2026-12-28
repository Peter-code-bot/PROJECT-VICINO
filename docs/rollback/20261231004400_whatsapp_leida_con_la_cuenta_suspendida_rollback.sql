-- Reversion de 20261231004400_whatsapp_leida_con_la_cuenta_suspendida.sql.
-- Deja la funcion de 20261217100000. No toca ninguna conversacion, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.marcar_leida_conversacion_whatsapp(p_conversacion_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_wamid TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION E'Necesitas iniciar sesi\u00f3n.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.conversaciones_whatsapp
     SET no_leidos = 0, updated_at = now()
   WHERE id = p_conversacion_id
     AND negocio_id = v_uid
     AND no_leidos > 0;

  SELECT wamid
    INTO v_wamid
    FROM public.mensajes_whatsapp
   WHERE conversacion_id = p_conversacion_id
     AND negocio_id = v_uid
     AND direccion = 'entrante'
   ORDER BY marca_tiempo DESC
   LIMIT 1;

  RETURN v_wamid;
END;
$$;

REVOKE ALL ON FUNCTION public.marcar_leida_conversacion_whatsapp(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_leida_conversacion_whatsapp(uuid) TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231004400';

COMMIT;
