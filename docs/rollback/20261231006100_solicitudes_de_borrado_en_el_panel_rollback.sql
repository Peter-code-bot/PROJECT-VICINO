-- Reversión de 20261231006100_solicitudes_de_borrado_en_el_panel.sql.
--
-- Quita las cuatro funciones con las que /admin/redes atiende a quien pide que se borre lo suyo. Antes hay que publicar una web
-- que no las llame: con la de ahora, la pantalla dice que no pudo cargar las solicitudes. Se atienden a mano, con la guía
-- docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md.
--
-- No se pierde nada: las solicitudes y lo que quedó en audit_log se quedan. Lo que ya se vació no regresa.
--
-- Va antes que la de 20261231001100.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Si alguna cambió después, aquí se perdería ese cambio.
DO $antes$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.solicitudes_de_borrado_abiertas()',          'f154e4e5260296be5114902b6318d3bc'),
      ('public.buscar_conversacion_para_vaciar(uuid,text)', '6c46f75bb4417b86fad90f59258cacd2'),
      ('public.vaciar_conversacion_de_red(uuid,text,uuid)', '70c705a333b63478e80744005b00887f'),
      ('public.cerrar_solicitud_de_borrado(uuid,text)',     '7fd33eec9072c43bdc9b30e95e3e644f')
    ) t(funcion, cuerpo)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    -- Ya no están si esto se corre otra vez.
    IF v_md5 IS NOT NULL AND v_md5 <> v.cuerpo THEN
      RAISE EXCEPTION 'El cuerpo vivo de % no es el que dejó la migración (md5 %). No se revierte nada.', v.funcion, v_md5;
    END IF;
  END LOOP;
END
$antes$;

DROP FUNCTION IF EXISTS public.cerrar_solicitud_de_borrado(uuid, text);
DROP FUNCTION IF EXISTS public.vaciar_conversacion_de_red(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.buscar_conversacion_para_vaciar(uuid, text);
DROP FUNCTION IF EXISTS public.solicitudes_de_borrado_abiertas();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006100';

NOTIFY pgrst, 'reload schema';

COMMIT;
