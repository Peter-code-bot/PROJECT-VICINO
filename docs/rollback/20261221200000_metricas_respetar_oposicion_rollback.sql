-- ===========================================================================
-- Reversion de 20261221200000_metricas_respetar_oposicion.sql
--
-- Devuelve externa() y purgar() a sus cuerpos de 20261202120000 y quita los dos
-- disparadores, su funcion y el indice. No recupera lo que la purga ya borro de
-- quien se opuso, y no toca la lista de oposicion.
--
-- OJO: con esto aplicado, la captura vuelve a ignorar la lista de oposicion.
-- Antes de revertir, apagarla:
--   UPDATE metricas_privadas.configuracion SET captura=false, panel=false WHERE id;
--
-- No hace falta correrla antes de la reversion de 20261202120000: aquella quita
-- el esquema entero y la columna, y con ellos todo lo de aqui.
-- Se aplica a mano y entera. Se puede correr dos veces.
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS metricas_oposicion ON actividad_panel_privada.interacciones_exclusiones;
DROP TRIGGER IF EXISTS metricas_configuracion_fija ON metricas_privadas.configuracion;
DROP FUNCTION IF EXISTS metricas_privadas.proteger_configuracion();

CREATE OR REPLACE FUNCTION metricas_privadas.externa(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_actor IS NOT NULL
    AND EXISTS(SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id=u.id
      WHERE u.id=p_actor AND NOT p.is_hidden AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM public.cuentas_internas c WHERE c.user_id=p_actor);
$$;

CREATE OR REPLACE FUNCTION metricas_privadas.purgar() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cutoff timestamptz:=now()-interval '1080 hours'; BEGIN
  DELETE FROM metricas_privadas.origen_altas WHERE registrada_en<=cutoff;
  DELETE FROM metricas_privadas.tokens_origen WHERE vence_en<=now();
  DELETE FROM metricas_privadas.hechos WHERE ocurrio_en<=cutoff;
  DELETE FROM metricas_privadas.episodios WHERE inicio<=cutoff;
  DELETE FROM metricas_privadas.contextos WHERE creada_en<=cutoff;
  UPDATE public.messages m SET metricas_contexto_id=NULL,metricas_respuesta_a=NULL WHERE m.metricas_contexto_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM metricas_privadas.contextos c WHERE c.id=m.metricas_contexto_id);
  DELETE FROM metricas_privadas.senales WHERE recibida_en<=cutoff;
  -- Sessions are retained only while referenced by retained visual signals.
  DELETE FROM metricas_privadas.sesiones s WHERE vence_en<=now() AND NOT EXISTS(SELECT 1 FROM metricas_privadas.senales se WHERE se.sesion_id=s.id);
  DELETE FROM metricas_privadas.cobertura WHERE dia<(now() AT TIME ZONE 'America/Mexico_City')::date-45;
  DELETE FROM metricas_privadas.salud WHERE dia<(now() AT TIME ZONE 'America/Mexico_City')::date-45;
  DELETE FROM metricas_privadas.auditoria WHERE fecha<=cutoff;
  DELETE FROM metricas_privadas.publicaciones_cerradas WHERE semana+interval '168 hours'<=cutoff;
  RETURN jsonb_build_object('purga_hasta',cutoff);
END $$;

-- Al final: bloquea messages hasta el COMMIT.
DROP INDEX IF EXISTS public.metricas_messages_respuesta_a;

COMMIT;
