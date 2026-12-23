-- Avisos de una venta por confirmar: un recordatorio antes de que venza, y que venció.
--
-- Para confirmar una venta hay 72 horas; después la cierra expire_stale_confirmations, que aquí no cambia. Un día antes
-- se le recuerda a quien falta por confirmar. Cuando ya venció, se les dice a las dos personas. Cada vez son un aviso
-- en la campana y un mensaje en el chat; al teléfono llega el mensaje, a quien no es su autor.
--
-- A quién no se le escribe:
--   * Con un bloqueo entre las dos: el chat está cerrado para ambas.
--   * Con una cuenta suspendida, solo de lo que todavía se puede hacer. Quien está suspendido puede confirmar un trato
--     previo y recibe su recordatorio; a quien trata con esa cuenta no se le recuerda, porque ya no puede abrir el
--     trato. Y como no se puede hacer uno nuevo, tampoco se dice que venció.
--   * Una venta con Pago al recibir tiene los avisos de su pago (pagos_aviso_chat).
--   * Si ya volvieron a pedir la venta, no se dice que la anterior venció.
--
-- Cuándo: cada 15 minutos de 8:00 a 21:45 en Puebla, porque suena en el teléfono y las ventas también se cierran de
-- madrugada. Si queda una hora o menos ya no se recuerda. Si la tarea estuvo parada, lo que se registró hace 7 días o
-- más ya no se avisa. Las ventas que al aplicar esta migración ya pasaron su plazo se dan por avisadas.
--
-- Orden con la web: cualquiera. La web de antes enseña los mensajes como cualquier otro; la nueva, sin aplicarla, no
-- tiene ninguno que enseñar.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261227000300_avisos_de_venta_por_confirmar_rollback.sql.
-- Prueba: scripts/test-avisos-de-venta-por-confirmar-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $marcas$
BEGIN
  -- Marcar una venta es cambiarla. Si un aviso al teléfono corriera con cualquier cambio, y no solo al registrarla,
  -- sonaría sin motivo: aquí se detiene.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
              WHERE t.tgrelid = 'public.sale_confirmations'::regclass AND NOT t.tgisinternal
                AND t.tgtype & 16 <> 0 AND t.tgattr::text = '' AND p.prosrc LIKE '%http_post%') THEN
    RAISE EXCEPTION 'avisar_ventas_por_confirmar: un aviso al teléfono corre con cualquier cambio de la venta';
  END IF;
  -- Con la función puesta, las marcas ya las lleva la tarea. Sin ella es la primera vez, o se vuelve a aplicar después
  -- del regreso, que conserva las columnas: lo que venció entretanto tampoco se avisa con retraso.
  IF to_regprocedure('public.avisar_ventas_por_confirmar()') IS NOT NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.sale_confirmations
    ADD COLUMN IF NOT EXISTS aviso_por_vencer_at timestamptz,
    ADD COLUMN IF NOT EXISTS aviso_vencida_at    timestamptz;
  UPDATE public.sale_confirmations SET aviso_vencida_at = now()
   WHERE modo_cobro = 'directo' AND status IN ('pending_confirmation', 'expired')
     AND created_at <= now() - interval '72 hours' AND aviso_vencida_at IS NULL;
END
$marcas$;

COMMENT ON COLUMN public.sale_confirmations.aviso_por_vencer_at IS
  'Cuándo se le recordó a quien falta por confirmar. La escribe avisar_ventas_por_confirmar().';
COMMENT ON COLUMN public.sale_confirmations.aviso_vencida_at IS
  'Cuándo se les dijo a las dos personas que venció. La escribe avisar_ventas_por_confirmar(). Las que ya habían pasado su plazo al aplicar la migración llevan esa fecha, sin aviso.';

CREATE OR REPLACE FUNCTION public.avisar_ventas_por_confirmar()
RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $avisar$
DECLARE
  v_venta record;
  v_data  jsonb;
  v_n     integer := 0;
BEGIN
  FOR v_venta IN
    SELECT s.id, s.chat_id, s.product_id, s.status = 'expired' AS vencida, son.falta, son.espera,
           CASE WHEN s.buyer_confirmed THEN 'si ya entregaste' ELSE 'si ya recibiste lo acordado' END AS si_ya,
           coalesce(s.terms_snapshot ->> 'title', 'producto') AS titulo,
           to_char((s.created_at + interval '72 hours') AT TIME ZONE 'America/Mexico_City', 'DD/MM "a las" FMHH12:MI AM') AS vence
      FROM public.sale_confirmations s
      JOIN public.chats c ON c.id = s.chat_id
     CROSS JOIN LATERAL (
       SELECT CASE WHEN s.buyer_confirmed THEN s.seller_id ELSE s.buyer_id END AS falta,
              CASE WHEN s.buyer_confirmed THEN s.buyer_id ELSE s.seller_id END AS espera) son
     WHERE s.modo_cobro = 'directo'
       AND ((s.status = 'pending_confirmation' AND s.aviso_por_vencer_at IS NULL
             AND s.created_at <= now() - interval '48 hours' AND s.created_at > now() - interval '71 hours')
         OR (s.status = 'expired' AND s.aviso_vencida_at IS NULL AND s.created_at > now() - interval '7 days'
             AND NOT EXISTS (SELECT 1 FROM public.sale_confirmations n
                              WHERE n.chat_id = s.chat_id AND n.product_id = s.product_id AND n.created_at > s.created_at)))
       AND NOT EXISTS (SELECT 1 FROM public.user_blocks b
                        WHERE (b.blocker_id = s.buyer_id AND b.blocked_id = s.seller_id)
                           OR (b.blocker_id = s.seller_id AND b.blocked_id = s.buyer_id))
       AND NOT EXISTS (SELECT 1 FROM public.profiles p
                        WHERE p.is_hidden AND (p.id = son.espera OR (p.id = son.falta AND s.status = 'expired')))
     ORDER BY s.created_at
     LIMIT 200
       -- El chat también: el mensaje cambia sus no leídos, y confirmar_venta toma el chat antes que la venta. Lo que
       -- otra transacción tenga tomado se salta sin esperar, así que no hay interbloqueo, y va en la vuelta siguiente.
       FOR UPDATE OF c, s SKIP LOCKED
  LOOP
    -- La marca y los avisos de una venta van juntos: si algo falla se deshacen, se reintenta en la vuelta siguiente y
    -- las demás ventas siguen.
    BEGIN
      v_data := jsonb_build_object('sale_id', v_venta.id, 'product_id', v_venta.product_id, 'chat_id', v_venta.chat_id);
      IF v_venta.vencida THEN
        UPDATE public.sale_confirmations SET aviso_vencida_at = now() WHERE id = v_venta.id;
        INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
        SELECT persona, 'sale_confirmation', 'Venta vencida',
               'La venta de "' || v_venta.titulo || '" venció sin confirmarse. Si el trato sigue en pie, vuelve a pedirla en el chat.', v_data
          FROM unnest(ARRAY[v_venta.falta, v_venta.espera]) AS persona;
        INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type, es_aviso_automatico)
        VALUES (v_venta.chat_id, v_venta.falta,
                'La venta de "' || v_venta.titulo || '" venció sin confirmarse. Si el trato sigue en pie, pueden volver a pedirla.',
                v_venta.id, 'venta_vencida', true);
      ELSE
        UPDATE public.sale_confirmations SET aviso_por_vencer_at = now() WHERE id = v_venta.id;
        INSERT INTO public.notifications (user_id, tipo, titulo, mensaje, data)
        VALUES (v_venta.falta, 'sale_confirmation', 'Falta tu confirmación',
                'La venta de "' || v_venta.titulo || '" vence el ' || v_venta.vence || '. Confírmala en el chat ' || v_venta.si_ya || '.', v_data);
        INSERT INTO public.messages (chat_id, autor_id, texto, sale_confirmation_id, message_type, es_aviso_automatico)
        VALUES (v_venta.chat_id, v_venta.espera,
                'Falta confirmar la venta de "' || v_venta.titulo || '". Vence el ' || v_venta.vence || '.',
                v_venta.id, 'venta_por_vencer', true);
      END IF;
      v_n := v_n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'avisar_ventas_por_confirmar: la venta % queda para la vuelta siguiente (%)', v_venta.id, SQLSTATE;
    END;
  END LOOP;
  RETURN v_n;
END
$avisar$;

-- Interna: la corre pg_cron, con los permisos de quien la programa. Desde la app no se puede llamar.
REVOKE ALL ON FUNCTION public.avisar_ventas_por_confirmar() FROM PUBLIC, anon, authenticated, service_role;

-- pg_cron cuenta en UTC, y Puebla va seis horas atrás todo el año.
SELECT cron.schedule('ventas-por-confirmar', '*/15 14-23,0-3 * * *', 'SELECT public.avisar_ventas_por_confirmar()');

DO $verifica$
DECLARE
  c_f CONSTANT regprocedure := 'public.avisar_ventas_por_confirmar()'::regprocedure;
BEGIN
  IF has_function_privilege('anon', c_f, 'EXECUTE') OR has_function_privilege('authenticated', c_f, 'EXECUTE')
     OR has_function_privilege('service_role', c_f, 'EXECUTE')
     OR has_column_privilege('authenticated', 'public.sale_confirmations', 'aviso_por_vencer_at', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.sale_confirmations', 'aviso_vencida_at', 'UPDATE') THEN
    RAISE EXCEPTION 'avisar_ventas_por_confirmar: permisos inesperados';
  END IF;
  IF (SELECT position('venci' || chr(243) || ' sin confirmarse' IN prosrc) FROM pg_catalog.pg_proc WHERE oid = c_f) = 0 THEN
    RAISE EXCEPTION 'avisar_ventas_por_confirmar: los acentos llegaron estropeados';
  END IF;
END
$verifica$;

NOTIFY pgrst, 'reload schema';
