-- Pago al recibir: pausar los cobros de todos los vendedores con un botón, y volver a permitirlos.
--
--   pagos_pausa_general (tabla nueva, una fila)
--       desde: cuándo empezó la pausa. Sin fila, o con NULL, no hay pausa.
--   pagos_pausar_todos (nueva, de admin)
--       Detiene a quien puede cobrar y a quien va a medio alta: 'suspendida', con el motivo 'pausa_general'.
--   pagos_reanudar_todos (nueva, de admin)
--       Regresa solo a quien detuvo la pausa y no tiene una alerta abierta. A quien ya estaba detenido no lo toca. Quien
--       se queda por su alerta pasa al motivo 'pausa_con_alerta': otra pausa tampoco lo regresa.
--   pagos_guardia_pausa (nueva, disparador)
--       Mientras dure, a nadie se le habilita ni se le reactiva, venga de donde venga (PT409 pausa_general).
--   pagos_fuera_de_banda
--       Un movimiento por fuera durante la pausa se queda con su propio motivo: la vuelta no reactiva esa cuenta.
--
-- Por qué basta con el estado de la cuenta. Al crear una orden, al entregar el formulario de la tarjeta y al teclear un
-- código la base exige una cuenta 'activa': quien quiere pagar lee lo de siempre, que los cobros de ese vendedor están
-- pausados. A quien ya tenía el formulario el banco todavía le puede apartar el monto, pero no se le cobra mientras dure
-- la pausa. Un aviso de Stripe no levanta una cuenta suspendida (pagos_actualizar_cuenta). Cancelar, devolver, reclamar y
-- soltar lo que venció no miran la cuenta y siguen igual. Un código que ya se tecleó termina de cobrarse.
--
-- La vuelta deja a cada quien como pagos_reactivar_cuenta: con lo último que Stripe dijo de su cuenta. No borra la
-- cuenta de códigos incorrectos.
--
-- ORDEN CON LA WEB: ninguno. Sin esta migración, /admin/pagos no enseña los botones.
--
-- FRENO. Parte del cuerpo de pagos_fuera_de_banda de 20261217090300. Si el vivo es otro, no aplica nada. Los que deja
-- esta migración también pasan: se puede repetir, y una pausa puesta sigue puesta.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231000400_pagos_pausa_general_rollback.sql
-- Prueba: scripts/test-pagos-pausa-general-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_fuera_de_banda(uuid, text)', '8278d5554b8253650e463e22de8a3516', '231464d2045b8b8c64850b6420b19aa0'),
      ('public.pagos_guardia_pausa()', NULL, '3c4f6ade025ca5f6fb0962e9c16b75c5'),
      ('public.pagos_pausar_todos(uuid, text)', NULL, '7ba52df09ecc4c175b76b255049060d6'),
      ('public.pagos_reanudar_todos(uuid, text)', NULL, '397d54bef44e5ffad531a988c04a4af1')
    ) t(funcion, antes, ahora)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
               WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.antes AND v_md5 IS DISTINCT FROM v.ahora THEN
      RAISE EXCEPTION 'pagos: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.',
        v.funcion, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

CREATE TABLE IF NOT EXISTS public.pagos_pausa_general (
  unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
  desde timestamptz
);
ALTER TABLE public.pagos_pausa_general ENABLE ROW LEVEL SECURITY;
-- Como las demás tablas de pagos: el panel la lee con la clave de servicio y nadie la escribe sin pasar por las RPC.
REVOKE ALL ON public.pagos_pausa_general FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.pagos_pausa_general TO service_role;

COMMENT ON TABLE public.pagos_pausa_general IS
  'La pausa de todos los cobros, en una sola fila. Sin fila, o con desde en NULL, no hay pausa. La escriben pagos_pausar_todos y pagos_reanudar_todos.';

-- La toman quien pausa y quien vuelve, solos, y las altas y reactivaciones, compartida. Estas no esperan: quien pausa
-- puede estar esperando la fila que ellas tienen, y se bloquearían entre sí.
CREATE OR REPLACE FUNCTION public.pagos_guardia_pausa()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_libre boolean;
BEGIN
  v_libre := pg_catalog.pg_try_advisory_xact_lock_shared(pg_catalog.hashtextextended('pagos:pausa', 0));
  -- En otra sentencia: ve la pausa que se haya confirmado antes de tomar la llave.
  IF NOT v_libre OR EXISTS (SELECT 1 FROM public.pagos_pausa_general g WHERE g.desde IS NOT NULL) THEN
    RAISE EXCEPTION 'pagos: pausa general' USING ERRCODE = 'PT409', HINT = 'pausa_general';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER pagos_guardia_pausa_alta
  BEFORE INSERT ON public.pagos_cuentas_vendedor
  FOR EACH ROW WHEN (NEW.habilitado_piloto)
  EXECUTE FUNCTION public.pagos_guardia_pausa();

CREATE OR REPLACE TRIGGER pagos_guardia_pausa
  BEFORE UPDATE ON public.pagos_cuentas_vendedor
  FOR EACH ROW WHEN ((NEW.habilitado_piloto AND NOT OLD.habilitado_piloto)
    OR (OLD.estado IN ('suspendida', 'desconectada') AND NEW.estado NOT IN ('suspendida', 'desconectada')))
  EXECUTE FUNCTION public.pagos_guardia_pausa();

-- Repetirla no cambia nada: la pausa conserva su fecha y ya no queda a quién detener.
CREATE OR REPLACE FUNCTION public.pagos_pausar_todos(p_actor_id uuid, p_nota text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_empieza    boolean;
  v_vendedores integer;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:pausa', 0));

  INSERT INTO public.pagos_pausa_general AS g (desde) VALUES (now())
  ON CONFLICT (unica) DO UPDATE SET desde = EXCLUDED.desde WHERE g.desde IS NULL;
  v_empieza := FOUND;

  -- Los mismos que cuenta la página antes de preguntar (apps/web/app/admin/pagos/pausa-general.tsx). La cuenta de quien
  -- ya se dio de baja no tiene a quién detener.
  UPDATE public.pagos_cuentas_vendedor cv
     SET estado = 'suspendida', suspendida_motivo = 'pausa_general', actualizada_at = now()
   WHERE cv.user_id IS NOT NULL AND cv.estado IN ('activa', 'pendiente', 'restringida')
     AND (cv.habilitado_piloto OR cv.cuenta_externa_id IS NOT NULL);
  GET DIAGNOSTICS v_vendedores = ROW_COUNT;

  IF v_empieza OR v_vendedores > 0 THEN
    INSERT INTO public.audit_log (actor_id, action, target_type, metadata)
    VALUES (p_actor_id, 'pagos.pagos_pausar_todos', 'pagos_pausa',
            jsonb_build_object('vendedores', v_vendedores, 'nota', btrim(p_nota)));
  END IF;
  RETURN jsonb_build_object('vendedores', v_vendedores);
END
$$;

-- Repetirla no cambia nada: sin pausa no reactiva a nadie. A quien se quedó detenido por una alerta se le reactiva solo
-- a él, después de atenderla (pagos_reactivar_cuenta).
CREATE OR REPLACE FUNCTION public.pagos_reanudar_todos(p_actor_id uuid, p_nota text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vendedores integer;
  v_siguen     integer;
BEGIN
  PERFORM public.pagos_exigir_admin(p_actor_id, p_nota);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pagos:pausa', 0));

  -- Primero la marca: con ella puesta, pagos_guardia_pausa no deja salir a ninguna cuenta.
  UPDATE public.pagos_pausa_general SET desde = NULL WHERE desde IS NOT NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('vendedores', 0, 'siguen', 0);
  END IF;

  UPDATE public.pagos_cuentas_vendedor cv
     SET estado = CASE WHEN cv.cuenta_externa_id IS NULL THEN 'pendiente'
                       WHEN cv.puede_cobrar THEN 'activa'
                       ELSE 'restringida' END,
         suspendida_motivo = NULL, actualizada_at = now()
   WHERE cv.user_id IS NOT NULL AND cv.estado = 'suspendida' AND cv.suspendida_motivo = 'pausa_general'
     AND NOT EXISTS (
       SELECT 1 FROM public.pagos_alertas a LEFT JOIN public.ordenes_pago o ON o.id = a.orden_id
        WHERE a.atendida_at IS NULL AND (a.cuenta_id = cv.id OR o.seller_id = cv.user_id));
  GET DIAGNOSTICS v_vendedores = ROW_COUNT;
  -- Quien se queda ya no está detenido por una pausa: sin este cambio, la siguiente lo regresaría sin que nadie lo
  -- decidiera.
  UPDATE public.pagos_cuentas_vendedor cv
     SET suspendida_motivo = 'pausa_con_alerta', actualizada_at = now()
   WHERE cv.user_id IS NOT NULL AND cv.estado = 'suspendida' AND cv.suspendida_motivo = 'pausa_general';
  GET DIAGNOSTICS v_siguen = ROW_COUNT;

  INSERT INTO public.audit_log (actor_id, action, target_type, metadata)
  VALUES (p_actor_id, 'pagos.pagos_reanudar_todos', 'pagos_pausa',
          jsonb_build_object('vendedores', v_vendedores, 'siguen', v_siguen, 'nota', btrim(p_nota)));
  RETURN jsonb_build_object('vendedores', v_vendedores, 'siguen', v_siguen);
END
$$;

-- El cuerpo de 20261217090300, con la pausa. Movimiento fuera de banda: la cuenta que lo hizo queda suspendida y hay una
-- alerta abierta para la orden.
CREATE OR REPLACE FUNCTION public.pagos_fuera_de_banda(p_orden_id uuid, p_evento text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  UPDATE public.pagos_cuentas_vendedor cv
     SET estado = 'suspendida',
         -- Detenida solo por la pausa general, este motivo manda: al volver no se reactiva.
         suspendida_motivo = CASE WHEN cv.estado = 'suspendida' AND cv.suspendida_motivo IS DISTINCT FROM 'pausa_general'
                                  THEN cv.suspendida_motivo ELSE 'fuera_de_banda' END,
         actualizada_at = now()
    FROM public.ordenes_pago o
   WHERE o.id = p_orden_id AND cv.proveedor = o.proveedor AND cv.cuenta_externa_id = o.cuenta_externa_id
  RETURNING cv.id INTO v_cuenta;
  PERFORM public.pagos_alertar('fuera_de_banda', p_orden_id, v_cuenta,
    jsonb_build_object('evento', public.pagos_hint_seguro(replace(p_evento, '.', '_'))));
END
$$;

REVOKE ALL ON FUNCTION public.pagos_fuera_de_banda(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_guardia_pausa() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pagos_pausar_todos(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_pausar_todos(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.pagos_reanudar_todos(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_reanudar_todos(uuid, text) TO service_role;

DO $verify$
DECLARE
  v   record;
  rol text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.pagos_fuera_de_banda(uuid, text)', '231464d2045b8b8c64850b6420b19aa0', false),
      ('public.pagos_guardia_pausa()', '3c4f6ade025ca5f6fb0962e9c16b75c5', false),
      ('public.pagos_pausar_todos(uuid, text)', '7ba52df09ecc4c175b76b255049060d6', true),
      ('public.pagos_reanudar_todos(uuid, text)', '397d54bef44e5ffad531a988c04a4af1', true)
    ) t(funcion, ahora, de_servicio)
  LOOP
    -- Corren como su dueño: el de las tablas, a quien RLS no le esconde filas.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.funcion::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
                      AND md5(replace(p.prosrc, chr(13), '')) = v.ahora
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.pagos_cuentas_vendedor'::regclass)
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.pagos_pausa_general'::regclass)) THEN
      RAISE EXCEPTION 'pagos: % no quedo como debe', v.funcion;
    END IF;
    FOREACH rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(rol, v.funcion, 'EXECUTE') IS DISTINCT FROM (v.de_servicio AND rol = 'service_role') THEN
        RAISE EXCEPTION 'pagos: permiso inesperado de % en %', rol, v.funcion;
      END IF;
    END LOOP;
  END LOOP;

  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.pagos_pausa_general'::regclass) THEN
    RAISE EXCEPTION 'pagos: pagos_pausa_general quedo sin RLS';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.pagos_pausa_general', 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c, LATERAL pg_catalog.aclexplode(c.relacl) a
                 WHERE c.oid = 'public.pagos_pausa_general'::regclass AND a.grantee <> c.relowner
                   AND NOT (a.grantee = 'service_role'::regrole AND a.privilege_type = 'SELECT')) THEN
    RAISE EXCEPTION 'pagos: permisos inesperados en pagos_pausa_general';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
