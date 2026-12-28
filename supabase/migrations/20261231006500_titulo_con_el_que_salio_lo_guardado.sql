-- Lo guardado que ya no está disponible dice el título que tenía cuando salió de la venta.
--
-- titulos_de_mis_guardados() (20261229001600) contestaba el título de ahora. Quien guardó algo busca lo que vio, y ese es el que
-- tenía mientras estaba disponible.
--
--   products_services.titulo_al_salir
--       El título con el que la publicación dejó de estar «disponible». NULL si lo está, si nació sin estarlo o si salió antes de
--       esta migración: ahí se sigue diciendo el de ahora. No se rellena nada y updated_at no se mueve.
--
--   zz_titulo_al_salir
--       Disparador BEFORE INSERT OR UPDATE. Lo pone al salir de «disponible», lo limpia al volver y, si no, lo deja como está. Va
--       al final (zz_) para ver el estado definitivo. authenticated tiene INSERT de la tabla entera: lo que mande ahí se ignora.
--
-- Vive en products_services porque se va con ella, y no la lee nadie más que la función: los permisos de lectura de esa tabla son
-- columna por columna y esta no se da a nadie. La función sigue contestando solo lo que guardó quien pregunta, con las mismas
-- condiciones.
--
-- ORDEN CON LA WEB: da igual. La función contesta las mismas tres columnas.
--
-- FRENO. La función tiene que ser la revisada, o esta. Al final comprueba que anon y authenticated no lean ni cambien la columna.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231006500_titulo_con_el_que_salio_lo_guardado_rollback.sql.
-- Prueba: scripts/test-que-era-lo-guardado-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_md5 text := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.titulos_de_mis_guardados()'));
BEGIN
  IF v_md5 IS NULL OR v_md5 NOT IN ('26eca60fdec56cff93cd7c03a9c39364', 'd384293d4f86467178ec5852cb291325') THEN
    RAISE EXCEPTION 'FRENO: titulos_de_mis_guardados no es la revisada (md5 %). No se aplica nada.', coalesce(v_md5, 'no existe');
  END IF;
END
$freno$;

ALTER TABLE public.products_services ADD COLUMN IF NOT EXISTS titulo_al_salir text;
REVOKE ALL (titulo_al_salir) ON public.products_services FROM PUBLIC, anon, authenticated;
COMMENT ON COLUMN public.products_services.titulo_al_salir IS
  'El título con el que dejó de estar disponible. Lo escribe solo el disparador zz_titulo_al_salir y lo lee solo titulos_de_mis_guardados(). Sin SELECT para clientes.';

CREATE OR REPLACE FUNCTION public.apuntar_titulo_al_salir()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $apunta$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.estatus = 'disponible' THEN
    NEW.titulo_al_salir := NULL;
  ELSIF OLD.estatus = 'disponible' THEN
    NEW.titulo_al_salir := OLD.titulo;
  ELSE
    NEW.titulo_al_salir := OLD.titulo_al_salir;
  END IF;
  RETURN NEW;
END
$apunta$;
REVOKE ALL ON FUNCTION public.apuntar_titulo_al_salir() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.apuntar_titulo_al_salir() IS
  'Disparador BEFORE INSERT OR UPDATE de products_services: guarda en titulo_al_salir el título con el que dejó de estar disponible, y lo limpia si vuelve a estarlo.';

CREATE OR REPLACE TRIGGER zz_titulo_al_salir
  BEFORE INSERT OR UPDATE ON public.products_services
  FOR EACH ROW
  EXECUTE FUNCTION public.apuntar_titulo_al_salir();

-- La de 20261229001600, con el título al salir por delante del de ahora. Lo demás es igual.
CREATE OR REPLACE FUNCTION public.titulos_de_mis_guardados()
RETURNS TABLE(id uuid, titulo text, motivo text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $guardados$
  SELECT p.id, coalesce(p.titulo_al_salir, p.titulo), p.estatus::text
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
  'De lo que guardó quien llama y ya no puede leer: id, el título que tenía cuando dejó de estar disponible y si está en pausa, agotado o eliminado. Nada de borradores, de lo oculto por moderación, de cuentas suspendidas ni entre bloqueados.';

REVOKE ALL ON FUNCTION public.titulos_de_mis_guardados() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.titulos_de_mis_guardados() TO authenticated, service_role;

DO $verifica$
BEGIN
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS r(rol), unnest(ARRAY['SELECT', 'UPDATE']) AS p(permiso)
     WHERE has_column_privilege(r.rol, 'public.products_services', 'titulo_al_salir', p.permiso)
  ) THEN
    RAISE EXCEPTION 'titulo_al_salir: un cliente puede leerla o cambiarla. No se aplica nada.';
  END IF;
  -- Sin sesión no hay nada guardado. De paso comprueba que la consulta corre con las tablas de esta base.
  PERFORM 1 FROM public.titulos_de_mis_guardados();
END
$verifica$;

NOTIFY pgrst, 'reload schema';
