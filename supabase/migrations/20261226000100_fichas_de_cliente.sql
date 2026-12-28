-- Etiquetas y un recordatorio por cliente. Son notas de quien vende para sí mismo.
--
-- Una fila por cliente: hasta 5 etiquetas y, si quiere, cuándo escribirle y para qué. El cliente no la ve ni sabe que
-- existe, y tampoco la lee el equipo desde la app.
--
-- Solo se guarda de alguien que ya le escribió: hace falta un chat donde esa persona compra y quien guarda vende.
-- Así no sirve para llevar apuntes de cualquiera.
--
-- Llegada la hora, cada 15 minutos, el recordatorio pasa a la campana de quien vende y se quita de la ficha. Al
-- teléfono no llega: eso lo decide la función send-push, que aquí no se toca.
--
-- Se van con la cuenta de cualquiera de los dos (ON DELETE CASCADE): delete_user_data no cambia.
--
-- SE APLICA ANTES DE PUBLICAR LA WEB QUE LA USA. No quita ni cambia nada: la web de hoy sigue igual.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261226000100_fichas_de_cliente_rollback.sql. Prueba: scripts/test-fichas-de-cliente-sql.ts.

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.etiquetas_de_cliente_validas(p_etiquetas text[])
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $validas$
  SELECT cardinality(p_etiquetas) <= 5
     AND coalesce(bool_and(e IS NOT NULL AND e = btrim(e) AND char_length(e) BETWEEN 1 AND 24), true)
     AND count(DISTINCT lower(e)) = count(*)
    FROM unnest(p_etiquetas) AS e;
$validas$;

-- La revisa la tabla con los permisos de quien guarda.
REVOKE ALL ON FUNCTION public.etiquetas_de_cliente_validas(text[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.etiquetas_de_cliente_validas(text[]) TO authenticated, service_role;

CREATE TABLE public.fichas_de_cliente (
  user_id      uuid        NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  cliente_id   uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  etiquetas    text[]      NOT NULL DEFAULT '{}' CHECK (public.etiquetas_de_cliente_validas(etiquetas)),
  recordar_el  timestamptz,
  recordar_que text        CHECK (btrim(recordar_que) <> '' AND char_length(recordar_que) <= 140),
  PRIMARY KEY (user_id, cliente_id),
  CHECK (user_id <> cliente_id),
  CHECK (recordar_que IS NULL OR recordar_el IS NOT NULL)
);

COMMENT ON TABLE public.fichas_de_cliente IS
  'Etiquetas y recordatorio que quien vende guarda de un cliente. Privadas: solo las lee y cambia quien las escribió.';

CREATE INDEX fichas_de_cliente_cliente_idx ON public.fichas_de_cliente (cliente_id);
CREATE INDEX fichas_de_cliente_recordar_idx ON public.fichas_de_cliente (recordar_el) WHERE recordar_el IS NOT NULL;

ALTER TABLE public.fichas_de_cliente ENABLE ROW LEVEL SECURITY;

CREATE POLICY fichas_de_cliente_leer ON public.fichas_de_cliente
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY fichas_de_cliente_borrar ON public.fichas_de_cliente
  FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
-- Al cambiarla se pide lo mismo que al guardarla: la app guarda con un upsert, que escribe también cliente_id.
CREATE POLICY fichas_de_cliente_guardar ON public.fichas_de_cliente
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.chats c WHERE c.vendedor_id = (SELECT auth.uid()) AND c.comprador_id = cliente_id)
  );
CREATE POLICY fichas_de_cliente_cambiar ON public.fichas_de_cliente
  FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid()))
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.chats c WHERE c.vendedor_id = (SELECT auth.uid()) AND c.comprador_id = cliente_id)
  );

-- Supabase le da todo a todos por defecto en una tabla nueva. user_id lo pone la base y nadie lo cambia.
REVOKE ALL ON public.fichas_de_cliente FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.fichas_de_cliente TO authenticated;
GRANT INSERT (cliente_id, etiquetas, recordar_el, recordar_que),
      UPDATE (cliente_id, etiquetas, recordar_el, recordar_que) ON public.fichas_de_cliente TO authenticated;

CREATE FUNCTION public.avisar_recordatorios_de_cliente()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $avisar$
DECLARE
  v_ficha record;
  v_chat  uuid;
  v_n     integer := 0;
BEGIN
  FOR v_ficha IN
    -- El nombre que esa persona muestra en la app: a una tienda se le nombra por su negocio, no por quien la lleva.
    SELECT f.user_id, f.cliente_id, f.recordar_que,
           public.profile_public_name(p.nombre, p.es_vendedor, p.seller_type, p.nombre_negocio) AS nombre
      FROM public.fichas_de_cliente f JOIN public.profiles p ON p.id = f.cliente_id
     WHERE f.recordar_el <= now()
     ORDER BY f.recordar_el
     LIMIT 500
       FOR UPDATE OF f SKIP LOCKED
  LOOP
    UPDATE public.fichas_de_cliente SET recordar_el = NULL, recordar_que = NULL
     WHERE user_id = v_ficha.user_id AND cliente_id = v_ficha.cliente_id;

    -- Con un bloqueo de por medio no hay chat al que volver: el recordatorio se quita sin avisar.
    SELECT c.id INTO v_chat FROM public.chats c
     WHERE c.vendedor_id = v_ficha.user_id AND c.comprador_id = v_ficha.cliente_id
       AND NOT EXISTS (SELECT 1 FROM public.user_blocks b
                        WHERE (b.blocker_id = v_ficha.user_id AND b.blocked_id = v_ficha.cliente_id)
                           OR (b.blocker_id = v_ficha.cliente_id AND b.blocked_id = v_ficha.user_id))
     LIMIT 1;
    CONTINUE WHEN v_chat IS NULL;

    INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
    VALUES (v_ficha.user_id, 'recordatorio_cliente',
            'Recordatorio: ' || left(v_ficha.nombre, 60),
            coalesce(v_ficha.recordar_que, 'Pediste que te recordáramos escribirle.'),
            jsonb_build_object('chat_id', v_chat));
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END
$avisar$;

-- Interna: la corre pg_cron. Desde la app no se puede llamar.
REVOKE ALL ON FUNCTION public.avisar_recordatorios_de_cliente() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('recordatorios-de-cliente', '*/15 * * * *', 'SELECT public.avisar_recordatorios_de_cliente()');

DO $verifica$
DECLARE
  c_t CONSTANT regclass := 'public.fichas_de_cliente'::regclass;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = c_t) THEN
    RAISE EXCEPTION 'fichas_de_cliente: sin RLS';
  END IF;
  IF has_any_column_privilege('anon', c_t, 'SELECT, INSERT, UPDATE') OR has_table_privilege('anon', c_t, 'DELETE')
     OR has_column_privilege('authenticated', c_t, 'user_id', 'INSERT') OR has_column_privilege('authenticated', c_t, 'user_id', 'UPDATE')
     OR has_function_privilege('authenticated', 'public.avisar_recordatorios_de_cliente()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.avisar_recordatorios_de_cliente()', 'EXECUTE') THEN
    RAISE EXCEPTION 'fichas_de_cliente: permisos inesperados';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
