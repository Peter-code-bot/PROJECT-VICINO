-- Reversión de 20261231006500_titulo_con_el_que_salio_lo_guardado.sql.
--
-- Lo guardado que ya no está disponible vuelve a decir el título de ahora. La función queda como la dejó 20261229001600. Se
-- pierden los títulos apuntados desde que se aplicó: lo demás de cada publicación no se toca, tampoco updated_at.
--
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.titulos_de_mis_guardados()
RETURNS TABLE(id uuid, titulo text, motivo text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $guardados$
  SELECT p.id, p.titulo, p.estatus::text
    FROM public.favorites f
    JOIN public.products_services p ON p.id = f.producto_id
    JOIN public.profiles v ON v.id = p.creador_id
   WHERE f.usuario_id = (SELECT auth.uid())
     AND p.creador_id <> (SELECT auth.uid())
     AND p.estatus IN ('pausado', 'agotado', 'eliminado')
     AND NOT p.is_hidden
     AND NOT v.is_hidden
     AND NOT (p.creador_id = ANY ((SELECT vicino_guard.bloqueados_conmigo())::uuid[]));
$guardados$;

COMMENT ON FUNCTION public.titulos_de_mis_guardados() IS
  'De lo que guardó quien llama y ya no puede leer: id, título y si está en pausa, agotado o eliminado. Nada de borradores, de lo oculto por moderación, de cuentas suspendidas ni entre bloqueados.';

DROP TRIGGER IF EXISTS zz_titulo_al_salir ON public.products_services;
DROP FUNCTION IF EXISTS public.apuntar_titulo_al_salir();
ALTER TABLE public.products_services DROP COLUMN IF EXISTS titulo_al_salir;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231006500';

NOTIFY pgrst, 'reload schema';

COMMIT;
