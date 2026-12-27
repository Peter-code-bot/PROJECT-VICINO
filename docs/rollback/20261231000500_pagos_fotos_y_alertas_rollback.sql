-- Reversión de 20261231000500_pagos_fotos_y_alertas. Se corre a mano, como postgres.
--
-- Las alertas nuevas dejan de avisar (se siguen viendo en /admin/pagos) y ruta_de_chat_referenciada vuelve al cuerpo de
-- 20260826420000. Los avisos ya escritos se quedan. La web no se toca.
--
-- Sin BEGIN/COMMIT a propósito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transacción. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261231000500 de
-- supabase_migrations.schema_migrations quitada en la misma transacción: sin eso la migración no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS pagos_avisar_de_alerta ON public.pagos_alertas;
DROP FUNCTION IF EXISTS public.pagos_avisar_de_alerta();

CREATE OR REPLACE FUNCTION public.ruta_de_chat_referenciada(p_ruta text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.messages m
    WHERE m.attachments @> jsonb_build_array(jsonb_build_object('path', p_ruta))
  );
$$;

COMMENT ON FUNCTION public.ruta_de_chat_referenciada(text) IS
  'Si algun mensaje referencia esa ruta de chat-media. SECURITY DEFINER a '
  'proposito: la policy de DELETE la usa, y bajo RLS un mensaje oculto por '
  'moderacion seria invisible y su foto volveria a ser borrable.';

NOTIFY pgrst, 'reload schema';
