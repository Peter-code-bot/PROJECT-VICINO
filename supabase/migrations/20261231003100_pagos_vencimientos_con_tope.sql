-- Pago al recibir: vencer no se corta a medias, y las órdenes que ya fallaron no les quitan el turno a las demás.
--
--   vencer_ordenes
--       Mira el reloj. A los 5 segundos deja de vencer y a los 6 deja de abrir alertas: lo hecho se guarda y lo demás
--       sigue en la vuelta siguiente, que es al minuto. La base corta la llamada a los 8 y ahí se perdería la vuelta
--       entera. La alerta de la que no pudo vencer se abre primero.
--   pagos_por_vencer
--       Las que ya fallaron al vencer (tuvieron una alerta inconsistencia) van en el último turno y al azar entre
--       ellas, como en vencer_ordenes. Las demás, de la de plazo más viejo a la más nueva. La lista sale al revés porque
--       pagos-trabajador la recorre de atrás para adelante. Deja de ser STABLE: usa random().
--
-- Las firmas, lo que contestan y los permisos son los mismos.
--
-- ORDEN CON LAS FUNCIONES: da igual. pagos-trabajador no cambia.
--
-- FRENO. Parte de los cuerpos de 20261222120000 y 20261223235600. Si el vivo es otro, no aplica nada. Los que deja esta
-- migración también pasan: se puede repetir.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231003100_pagos_vencimientos_con_tope_rollback.sql
-- Prueba: scripts/test-pagos-vencimientos-con-tope-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.vencer_ordenes()', 'd6268390368bb6e35275f15182058a77', '67bbaf16601e807dbcbb8e8834078439'),
      ('public.pagos_por_vencer(integer)', '77e3bb1cfcf5e1e3cff43d8a9a3e42ab', 'a78552e70ff0c9d7a33e6b37b0427a84')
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

-- Vencimientos, una vuelta por minuto. Nunca anula una orden con código verificado: la escala. Los candados de cada orden
-- duran hasta el final de la vuelta, así que no espera los de nadie.
CREATE OR REPLACE FUNCTION public.vencer_ordenes()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '500ms'
AS $$
DECLARE
  v_fila       record;
  v_orden      public.ordenes_pago%ROWTYPE;
  v_expiradas  integer := 0;
  v_canceladas integer := 0;
  v_fallidas   uuid[]  := '{}';
  v_alertas    jsonb   := '[]'::jsonb;
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;

  -- Una vuelta a la vez: la que llega con otra en curso no tiene nada que hacer.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('pagos:vencer', 0)) THEN
    RETURN jsonb_build_object('expiradas', 0, 'canceladas', 0, 'alertas', v_alertas);
  END IF;

  -- pendiente_pago vencida -> expirada; autorizada sin entrega a tiempo -> cancelada; las dos con anular si
  -- hay pago externo. Hasta 20 por vuelta. Mira 60, por las ocupadas. Las que ya fallaron (tuvieron una alerta
  -- inconsistencia) van al final y al azar: por muchas que sean no tapan a las demas, y todas se vuelven a intentar.
  FOR v_fila IN
    SELECT o.id, o.chat_id, o.sale_confirmation_id, o.seller_id
      FROM public.ordenes_pago o
     CROSS JOIN LATERAL (SELECT EXISTS (
             SELECT 1 FROM public.pagos_alertas a
              WHERE a.tipo = 'inconsistencia' AND a.orden_id = o.id) AS ya_fallo) f
     WHERE (o.estado = 'pendiente_pago' AND o.pagar_antes_de < now())
        OR (o.estado = 'autorizada' AND o.entregar_antes_de < now())
     ORDER BY f.ya_fallo, CASE WHEN f.ya_fallo THEN random() END,
              CASE o.estado WHEN 'autorizada' THEN o.entregar_antes_de ELSE o.pagar_antes_de END, o.id
     LIMIT 60
  LOOP
    -- La base corta la llamada a los 8 s, contados desde statement_timestamp(), y con ella se perderia lo hecho. A
    -- los 5 deja las que faltan para la siguiente vuelta.
    EXIT WHEN v_expiradas + v_canceladas >= 20 OR clock_timestamp() > statement_timestamp() + interval '5 seconds';
    BEGIN
      -- El orden de pagos_bloquear_orden, sin esperar.
      IF v_fila.chat_id IS NOT NULL THEN
        PERFORM 1 FROM public.chats c WHERE c.id = v_fila.chat_id FOR UPDATE NOWAIT;
      END IF;
      IF v_fila.sale_confirmation_id IS NOT NULL THEN
        PERFORM 1 FROM public.sale_confirmations s WHERE s.id = v_fila.sale_confirmation_id FOR UPDATE NOWAIT;
      END IF;
      IF v_fila.seller_id IS NOT NULL AND NOT pg_catalog.pg_try_advisory_xact_lock(
           pg_catalog.hashtextextended('pagos:vendedor:' || v_fila.seller_id::text, 0)) THEN
        RAISE EXCEPTION 'pagos: vendedor ocupado' USING ERRCODE = 'lock_not_available';
      END IF;
      SELECT * INTO v_orden FROM public.ordenes_pago o WHERE o.id = v_fila.id FOR UPDATE NOWAIT;

      IF v_orden.estado = 'pendiente_pago' AND v_orden.pagar_antes_de < now() THEN
        PERFORM public.pagos_cambiar_estado(v_orden.id, 'pendiente_pago', 'expirada', 'orden.expirada');
        IF v_orden.pago_externo_id IS NOT NULL THEN
          PERFORM public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        END IF;
        v_expiradas := v_expiradas + 1;
      ELSIF v_orden.estado = 'autorizada' AND v_orden.entregar_antes_de < now() AND NOT EXISTS (
              SELECT 1 FROM public.ordenes_codigo_entrega c
               WHERE c.orden_id = v_orden.id AND c.verificado_at IS NOT NULL) THEN
        PERFORM public.pagos_cambiar_estado(v_orden.id, 'autorizada', 'cancelada', 'entrega.vencida');
        IF v_orden.pago_externo_id IS NOT NULL THEN
          PERFORM public.pagos_crear_operacion(v_orden.id, 'anular', v_orden.monto_autorizado, NULL, interval '0');
        END IF;
        v_canceladas := v_canceladas + 1;
      END IF;
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected THEN
        NULL;  -- ocupada: la siguiente vuelta la toma
      WHEN OTHERS THEN
        RAISE WARNING 'pagos: la orden % no pudo vencer (%)', v_fila.id, SQLSTATE;
        v_fallidas := v_fallidas || v_fila.id;
    END;
  END LOOP;

  -- Alertas: captura_pendiente sin cambios hace mas de 10 min (nunca anula), viva sin captura y cerca del
  -- vencimiento de la autorizacion, y la que no pudo vencer. Una por episodio: si desde el ultimo cambio de la
  -- orden ya hubo una de ese tipo, abierta o atendida, no se repite. La que no pudo vencer no cambia al fallar, asi
  -- que atenderla no la calla: vuelve a las 24 horas. Tampoco la calla otra inconsistencia ya atendida.
  FOR v_fila IN
    SELECT o.id, t.tipo, t.detalle
      FROM public.ordenes_pago o
     CROSS JOIN LATERAL (VALUES
             ('captura_atascada', o.estado = 'captura_pendiente' AND o.actualizada_at < now() - interval '10 minutes',
                '{}'::jsonb),
             ('autorizacion_por_vencer', o.estado IN ('autorizada', 'captura_pendiente', 'captura_fallida', 'en_disputa')
                AND o.monto_capturado = 0 AND o.vence_autorizacion_at - interval '6 hours' < now(), '{}'),
             ('inconsistencia', o.id = ANY (v_fallidas), '{"motivo": "vencimiento_fallido"}')
           ) t(tipo, toca, detalle)
     WHERE t.toca AND NOT EXISTS (
             SELECT 1 FROM public.pagos_alertas a
              WHERE a.tipo = t.tipo AND a.orden_id = o.id AND a.creada_at >= o.actualizada_at
                AND a.detalle @> t.detalle
                AND (t.tipo <> 'inconsistencia' OR coalesce(a.atendida_at, now()) > now() - interval '24 hours'))
     -- Primero la que no pudo vencer: esa alerta es la que la manda al final.
     ORDER BY t.tipo <> 'inconsistencia', o.actualizada_at, o.id
  LOOP
    EXIT WHEN clock_timestamp() > statement_timestamp() + interval '6 seconds';  -- la siguiente vuelta abre las demas
    BEGIN
      IF public.pagos_alertar(v_fila.tipo, v_fila.id, NULL, v_fila.detalle) THEN
        v_alertas := v_alertas || jsonb_build_object('alerta', v_fila.tipo, 'orden_id', v_fila.id);
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      NULL;  -- la orden esta en uso: se abre en la siguiente vuelta
    END;
  END LOOP;

  -- Reservas pendientes de ordenes terminadas: ya no se piden.
  WITH cerradas AS (
    SELECT op.id
      FROM public.pagos_operaciones op
      JOIN public.ordenes_pago o ON o.id = op.orden_id
     WHERE op.tipo = 'reservar' AND op.estado = 'pendiente' AND o.estado IN ('cancelada', 'expirada', 'reembolsada')
       FOR UPDATE OF op SKIP LOCKED
  )
  UPDATE public.pagos_operaciones op
     SET estado = 'fallo', resuelta_at = now(), respuesta = op.respuesta || '{"codigo": "orden_cerrada"}'::jsonb
    FROM cerradas c
   WHERE c.id = op.id;

  RETURN jsonb_build_object('expiradas', v_expiradas, 'canceladas', v_canceladas, 'alertas', v_alertas);
END
$$;

-- Solo de lectura y solo para el servidor: las órdenes sin pagar que ya tienen un pago y vencen en los próximos dos
-- minutos, o ya vencieron.
CREATE OR REPLACE FUNCTION public.pagos_por_vencer(p_limite integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'canal' USING ERRCODE = '42501', HINT = 'canal_de_servidor';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object('orden_id', v.id, 'proveedor', v.proveedor,
             'cuenta_externa_id', v.cuenta_externa_id, 'pago_externo_id', v.pago_externo_id)
             ORDER BY v.turno DESC), '[]'::jsonb)
      FROM (SELECT o.id, o.proveedor, o.cuenta_externa_id, o.pago_externo_id,
                   row_number() OVER (ORDER BY f.ya_fallo, CASE WHEN f.ya_fallo THEN random() END,
                     o.pagar_antes_de, o.id) AS turno
              FROM public.ordenes_pago o
             CROSS JOIN LATERAL (SELECT EXISTS (
                     SELECT 1 FROM public.pagos_alertas a
                      WHERE a.tipo = 'inconsistencia' AND a.orden_id = o.id) AS ya_fallo) f
             WHERE o.estado = 'pendiente_pago' AND o.pago_externo_id IS NOT NULL
               AND o.pagar_antes_de < now() + interval '2 minutes'
             ORDER BY turno
             LIMIT greatest(1, least(coalesce(p_limite, 20), 100))) v);
END
$$;

REVOKE ALL ON FUNCTION public.vencer_ordenes() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.vencer_ordenes() TO service_role;
REVOKE ALL ON FUNCTION public.pagos_por_vencer(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pagos_por_vencer(integer) TO service_role;

DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.vencer_ordenes()', '67bbaf16601e807dbcbb8e8834078439', ARRAY['search_path=""', 'lock_timeout=500ms']),
      ('public.pagos_por_vencer(integer)', 'a78552e70ff0c9d7a33e6b37b0427a84', ARRAY['search_path=""'])
    ) t(funcion, ahora, config)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.funcion::regprocedure AND p.prosecdef AND p.proconfig = v.config
                      AND p.provolatile = 'v' AND md5(replace(p.prosrc, chr(13), '')) = v.ahora
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.ordenes_pago'::regclass))
       OR has_function_privilege('anon', v.funcion, 'EXECUTE')
       OR has_function_privilege('authenticated', v.funcion, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v.funcion, 'EXECUTE') THEN
      RAISE EXCEPTION 'pagos: % no quedo como debe', v.funcion;
    END IF;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
