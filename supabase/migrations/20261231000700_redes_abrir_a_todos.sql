-- "Mis redes": abrir a todas las tiendas, sin agregarlas de una en una.
--
--   redes_privadas.ajustes      tabla nueva, de una sola fila. Nace con abierto_a_todos en false.
--   en_el_piloto                prendido el ajuste, le dice que si a cualquier cuenta que venda, este o no en la lista. Que no
--                               este suspendida lo sigue pidiendo exigir_que_pueda_conectar, que no cambia.
--   abrir_redes_a_todos         nueva. Lo prende o lo apaga, y deja su renglon en audit_log. Solo la llama el servidor, que
--                               antes pide la clave de seguridad del panel: con la pura sesion de un administrador no se puede.
--   redes_abiertas_a_todos      nueva. Como esta, para el panel.
--
-- Aplicarla no abre nada. Apagarlo despues no desconecta a nadie: quien ya conecto recibe, contesta y suelta como siempre, y
-- solo deja de poder conectar otra vez si no esta en la lista. La lista (redes_privadas.habilitados) no se toca.
--
-- ORDEN CON LA WEB: ninguno. La de antes ya pregunta con puedo_conectar_redes, y la nueva sin esto no ensena el boton.
--
-- FRENO. en_el_piloto tiene que ser la de 20261228000000, o ya la de aqui. Con esta puesta, aquella no se puede repetir: se
-- detiene sola y no cambia nada. Ya se detenia desde 20261229000300, y dice que "alguna tabla quedo sin RLS" aunque todas la
-- tienen: es que hay mas tablas de las que espera. Para regresar, primero la reversion de esta.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir: no mueve el ajuste.
-- Reversion: docs/rollback/20261231000700_redes_abrir_a_todos_rollback.sql. Va antes que la de 20261228000000.
-- Prueba: scripts/test-redes-abrir-a-todos-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('redes_privadas.en_el_piloto(uuid)',        'e8d707684440d1ee5db108f10b0dd80d', '1cc99cbdfa8ef054556a2c0e192ac3c7'),
      -- Las nuevas: no estan, o son estas.
      ('public.abrir_redes_a_todos(uuid,boolean)', NULL, 'a4c94ebea8ba9c8895c4dda3b318de2b'),
      ('public.redes_abiertas_a_todos()',          NULL, '10e156048f953666afc9a56005383632')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'redes: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

CREATE TABLE IF NOT EXISTS redes_privadas.ajustes (
  -- Una sola fila: solo cabe un true.
  unico           BOOLEAN PRIMARY KEY DEFAULT true CHECK (unico),
  abierto_a_todos BOOLEAN NOT NULL DEFAULT false,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE redes_privadas.ajustes IS 'Una fila. abierto_a_todos: puede conectar sus redes cualquier tienda, y no solo las de habilitados.';

ALTER TABLE redes_privadas.ajustes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE redes_privadas.ajustes FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO redes_privadas.ajustes DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION redes_privadas.en_el_piloto(p_negocio_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_negocio_id AND p.es_vendedor IS TRUE
       AND (EXISTS (SELECT 1 FROM redes_privadas.ajustes a WHERE a.abierto_a_todos)
            OR EXISTS (SELECT 1 FROM redes_privadas.habilitados h WHERE h.negocio_id = p.id AND h.habilitado)));
$$;

CREATE OR REPLACE FUNCTION public.redes_abiertas_a_todos()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM redes_privadas.ajustes WHERE abierto_a_todos);
$$;

CREATE OR REPLACE FUNCTION public.abrir_redes_a_todos(p_actor_id UUID, p_abierto BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor_id IS NULL OR p_abierto IS NULL THEN
    RAISE EXCEPTION 'Falta quien lo pide, o que pide.' USING ERRCODE = '22023';
  END IF;
  -- Directo en user_roles: sin sesion, has_role contesta que no de cualquiera.
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_actor_id AND role = 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Solo un administrador puede cambiar esto.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO redes_privadas.ajustes AS a (abierto_a_todos) VALUES (p_abierto)
  ON CONFLICT (unico) DO UPDATE
     SET abierto_a_todos = EXCLUDED.abierto_a_todos, updated_at = now()
   WHERE a.abierto_a_todos <> EXCLUDED.abierto_a_todos;
  -- En la misma transaccion que el cambio. Si ya estaba asi no hay nada que anotar.
  IF FOUND THEN
    INSERT INTO public.audit_log (actor_id, action, target_type, target_id, metadata)
    VALUES (p_actor_id, 'redes.abrir_a_todos', 'redes', 'todas', jsonb_build_object('abierto', p_abierto));
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION redes_privadas.en_el_piloto(UUID)           FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.redes_abiertas_a_todos()             FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.abrir_redes_a_todos(UUID, BOOLEAN)   FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redes_abiertas_a_todos()           TO service_role;
GRANT EXECUTE ON FUNCTION public.abrir_redes_a_todos(UUID, BOOLEAN) TO service_role;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  IF (SELECT count(*) FROM redes_privadas.ajustes) <> 1 THEN
    RAISE EXCEPTION 'redes_privadas.ajustes no quedo con una sola fila';
  END IF;

  -- `rol` es el unico de fuera que la llama; vacio, ninguno.
  FOR v IN SELECT * FROM (VALUES
      ('redes_privadas.en_el_piloto(uuid)',        '1cc99cbdfa8ef054556a2c0e192ac3c7', false, NULL),
      ('public.redes_abiertas_a_todos()',          '10e156048f953666afc9a56005383632', true,  'service_role'),
      ('public.abrir_redes_a_todos(uuid,boolean)', 'a4c94ebea8ba9c8895c4dda3b318de2b', true,  'service_role')
    ) t(funcion, cuerpo, definer, rol)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND p.prosecdef = v.definer
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=""']
                      -- El mismo dueno que la tabla: corre con sus permisos.
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'redes_privadas.ajustes'::regclass)) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') <> (v_rol IS NOT DISTINCT FROM v.rol) THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;

  -- Lo privado sigue siendo privado: con RLS, y sin nada para nadie de fuera.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
              WHERE c.relnamespace = 'redes_privadas'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'redes_privadas: alguna tabla quedo sin RLS';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r WHERE has_schema_privilege(r, 'redes_privadas', 'USAGE'))
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c, aclexplode(c.relacl) a
                 WHERE c.relnamespace = 'redes_privadas'::regnamespace AND a.grantee <> c.relowner)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.pronamespace = 'redes_privadas'::regnamespace AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION 'redes_privadas: permisos inesperados';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.prosrc LIKE '%redes_privadas%' AND has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'redes_privadas: se llega sin sesion por alguna funcion';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
