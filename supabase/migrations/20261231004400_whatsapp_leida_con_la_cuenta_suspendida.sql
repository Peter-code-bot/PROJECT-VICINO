-- Marcar leida una conversacion de WhatsApp sigue la misma regla que las de Instagram y Messenger (20261223235800): deja en cero los
-- sin leer, y con la cuenta suspendida no contesta cual fue el ultimo mensaje, asi que a quien escribio no se le confirma la lectura.
--
-- ORDEN CON LA WEB: ninguno. La firma es la misma, y la web de hoy ya sabe que hacer cuando no hay mensaje que confirmar.
--
-- FRENO. La funcion tiene que ser la de 20261217100000, o la de este archivo.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231004400_whatsapp_leida_con_la_cuenta_suspendida_rollback.sql
-- Prueba: scripts/test-whatsapp-leida-con-la-cuenta-suspendida-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_huella text := (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
                     WHERE oid = to_regprocedure('public.marcar_leida_conversacion_whatsapp(uuid)'));
BEGIN
  IF to_regprocedure('vicino_guard.cuenta_suspendida()') IS NULL THEN
    RAISE EXCEPTION 'Falta vicino_guard.cuenta_suspendida(), de 20260912120000';
  END IF;
  IF v_huella IS DISTINCT FROM 'b98d457a59353c65c6083142c3b51cb6' AND v_huella IS DISTINCT FROM 'b3f98c7af1f505997e39b54c7642c982' THEN
    RAISE EXCEPTION 'marcar_leida_conversacion_whatsapp no es la que se reviso (%). Hay que mirarla antes de seguir.', v_huella;
  END IF;
END;
$freno$;

-- Pone a cero los no leidos y devuelve el wamid del ultimo mensaje del cliente, para confirmarle a Meta la lectura. NULL si no hay
-- entrantes, o con la cuenta suspendida.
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

  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RETURN NULL;
  END IF;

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
