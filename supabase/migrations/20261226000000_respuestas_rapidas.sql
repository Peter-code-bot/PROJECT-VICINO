-- Respuestas rápidas del chat: textos propios que la persona guarda con un nombre y mete en la caja de escribir.
--
-- Cada quien ve y cambia solo las suyas. Nadie más las lee, tampoco el equipo desde la app.
--
-- Hasta 20 por persona. El tope lo cuenta un disparador, con un candado por persona: dos guardados a la vez no lo pasan.
-- El nombre no se repite entre las de una misma persona, sin distinguir mayúsculas: con «/» se buscan por nombre.
--
-- Al dar de baja la cuenta se van con el perfil (ON DELETE CASCADE): delete_user_data no cambia.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA USA. No quita ni cambia nada: la web de hoy sigue igual.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261226000000_respuestas_rapidas_rollback.sql. Prueba: scripts/test-respuestas-rapidas-sql.ts.

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.respuestas_rapidas (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  nombre     text        NOT NULL CHECK (nombre = btrim(nombre) AND char_length(nombre) BETWEEN 1 AND 40),
  texto      text        NOT NULL CHECK (btrim(texto) <> '' AND char_length(texto) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.respuestas_rapidas IS
  'Respuestas rápidas del chat. Privadas: cada persona lee y cambia solo las suyas. Máximo 20.';

CREATE UNIQUE INDEX respuestas_rapidas_user_nombre_key ON public.respuestas_rapidas (user_id, lower(nombre));

ALTER TABLE public.respuestas_rapidas ENABLE ROW LEVEL SECURITY;

CREATE POLICY respuestas_rapidas_propias ON public.respuestas_rapidas
  FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- Supabase le da todo a todos por defecto en una tabla nueva. Aquí se escribe solo el nombre y el texto.
REVOKE ALL ON public.respuestas_rapidas FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.respuestas_rapidas TO authenticated;
GRANT INSERT (nombre, texto), UPDATE (nombre, texto) ON public.respuestas_rapidas TO authenticated;

CREATE FUNCTION public.respuestas_rapidas_tope()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $tope$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vicino:respuestas_rapidas:' || NEW.user_id::text, 0));
  IF (SELECT count(*) FROM public.respuestas_rapidas r WHERE r.user_id = NEW.user_id) >= 20 THEN
    RAISE EXCEPTION 'Ya tienes 20 respuestas rápidas. Borra una para agregar otra.' USING ERRCODE = 'PT409', HINT = 'tope_de_respuestas';
  END IF;
  RETURN NEW;
END
$tope$;

REVOKE ALL ON FUNCTION public.respuestas_rapidas_tope() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER respuestas_rapidas_tope
  BEFORE INSERT ON public.respuestas_rapidas
  FOR EACH ROW EXECUTE FUNCTION public.respuestas_rapidas_tope();

DO $verifica$
DECLARE
  c_t CONSTANT regclass := 'public.respuestas_rapidas'::regclass;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = c_t) THEN
    RAISE EXCEPTION 'respuestas_rapidas: sin RLS';
  END IF;
  IF has_any_column_privilege('anon', c_t, 'SELECT, INSERT, UPDATE') OR has_table_privilege('anon', c_t, 'DELETE')
     OR has_column_privilege('authenticated', c_t, 'user_id', 'INSERT')
     OR has_column_privilege('authenticated', c_t, 'user_id', 'UPDATE')
     OR NOT has_column_privilege('authenticated', c_t, 'texto', 'INSERT') THEN
    RAISE EXCEPTION 'respuestas_rapidas: permisos inesperados';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
