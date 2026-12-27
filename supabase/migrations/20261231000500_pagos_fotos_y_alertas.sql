-- Pago al recibir: la foto de un reclamo se conserva, y cada alerta nueva le llega a administración.
--
--   ruta_de_chat_referenciada
--       Dice si una foto del chat está en uso: en un mensaje o en un reclamo. La consulta la regla de almacenamiento que
--       deja quitar lo que se subió y todavía no se manda. La regla no cambia.
--   pagos_avisar_de_alerta (nueva, disparador)
--       Por cada alerta nueva, un aviso a cada persona administradora: en la campana y en el teléfono, con lo que pasó
--       y sin datos de nadie. Abre /admin/pagos. Una alerta que sigue abierta no se vuelve a escribir (pagos_alertar),
--       así que tampoco vuelve a sonar. La de un movimiento que se sigue intentando se abre otra vez si alguien la
--       atiende antes de que termine: se ve en la página, pero no vuelve a sonar. Si el aviso falla, la alerta y el pago
--       siguen.
--
-- Necesita pagos_avisar_a, de 20261231000300.
--
-- ORDEN CON LA WEB: el de 20261231000300. Mientras no haya compras ni vendedores en el piloto, primero esta migración;
-- al revés también sirve, porque no hay de qué alertar. Si ya los hay, primero la web.
--
-- FRENO. Parte del cuerpo de ruta_de_chat_referenciada de 20260826420000. Si el vivo es otro, no aplica nada. Los que
-- deja esta migración también pasan: se puede repetir.
--
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261231000500_pagos_fotos_y_alertas_rollback.sql
-- Prueba: scripts/test-pagos-fotos-y-alertas-sql.ts

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     record;
  v_md5 text;
BEGIN
  IF to_regprocedure('public.pagos_avisar_a(uuid, text, text, text, jsonb, text)') IS NULL THEN
    RAISE EXCEPTION 'pagos: primero 20261231000300 (falta pagos_avisar_a). No se aplica nada.';
  END IF;
  FOR v IN SELECT * FROM (VALUES
      ('public.ruta_de_chat_referenciada(text)', '32dc56dcde6f27656cd856dd5d0bddba', 'd83632f4e71a1567149d8c3bce7b28c0'),
      ('public.pagos_avisar_de_alerta()', NULL, 'cb415d151d6fd50df721f2e1f9c3ddcd')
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
  ) OR EXISTS (
    SELECT 1 FROM public.ordenes_reclamos r
    WHERE p_ruta = ANY (r.evidencia)
  );
$$;

COMMENT ON FUNCTION public.ruta_de_chat_referenciada(text) IS
  'Si algún mensaje o reclamo usa esa ruta de chat-media. La consulta la regla que deja quitar lo que no se ha mandado. SECURITY DEFINER a propósito: quien llama no ve un mensaje oculto por moderación, y su foto volvería a poder quitarse.';

-- Lo que dice es lo que explica la página (TEXTOS_DE_ALERTA, apps/web/lib/pagos/alertas.ts), sin el qué hacer. La prueba
-- falla si un tipo de allá no tiene aquí su texto. Uno que no se conoce lleva el general.
CREATE OR REPLACE FUNCTION public.pagos_avisar_de_alerta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cual   text;
  v_titulo text;
  v_paso   text;
  v_para   uuid;
BEGIN
  -- Un movimiento que no termina se reintenta solo. Si alguien atiende su alerta antes, el siguiente intento abre otra
  -- igual: de esa ya se avisó y no vuelve a sonar. A las 24 horas de atendida sí, que es cuando vencer_ordenes insiste
  -- con la orden que no pudo cerrar.
  IF NEW.tipo IN ('operacion_atascada', 'inconsistencia') AND EXISTS (
       SELECT 1 FROM public.pagos_alertas a
        WHERE a.tipo = NEW.tipo AND a.orden_id = NEW.orden_id AND a.detalle = NEW.detalle
          AND a.atendida_at > now() - interval '24 hours') THEN
    RETURN NULL;
  END IF;

  -- El mismo tipo cuenta cosas distintas según su detalle.
  v_cual := CASE
    WHEN NEW.tipo = 'contracargo' AND NEW.detalle ->> 'estado' IN ('ganado', 'perdido')
      THEN 'contracargo_' || (NEW.detalle ->> 'estado')
    WHEN NEW.tipo = 'inconsistencia' AND NEW.detalle ->> 'motivo' = 'vencimiento_fallido' THEN 'vencimiento_fallido'
    ELSE NEW.tipo END;

  SELECT t.titulo, t.paso INTO v_titulo, v_paso FROM (VALUES
      ('fuera_de_banda', 'Un pago se movió por fuera de VICINO',
       'El procesador avisó de un cobro, una anulación o un reembolso que VICINO no pidió. La cuenta del vendedor quedó suspendida.'),
      ('captura_fallida', 'No se pudo cobrar una venta entregada',
       'El comprador ya dio su código de entrega, pero el procesador rechazó el cobro.'),
      ('captura_atascada', 'Un cobro lleva más de 10 minutos sin confirmarse',
       'El comprador ya dio su código, pero el procesador todavía no confirma el cobro. El sistema lo sigue intentando.'),
      ('operacion_atascada', 'Un movimiento de dinero no se termina',
       'VICINO lo intentó 10 veces o más y el procesador no da una respuesta clara. El sistema lo sigue intentando.'),
      ('anulacion_fallida', 'No se pudo liberar el monto apartado',
       'La orden ya se cerró, pero el procesador no aceptó soltar el monto. Puede seguir apartado en la tarjeta del comprador.'),
      ('reembolso_fallido', 'Un reembolso no salió',
       'El procesador rechazó la devolución. El comprador todavía no tiene su dinero.'),
      ('autorizacion_vencida', 'El apartado venció antes de cobrar',
       'El comprador ya dio su código, pero el banco soltó el monto antes del cobro. La orden se canceló y ya no se puede cobrar.'),
      ('autorizacion_por_vencer', 'A un monto apartado le quedan pocas horas',
       'Si no se cobra o se cancela pronto, el banco lo suelta y ya no se podrá cobrar.'),
      ('vendedor_suspendido', 'Se suspendió la cuenta de un vendedor',
       'Se escribieron demasiados códigos de entrega incorrectos. El vendedor no puede recibir pagos con tarjeta.'),
      ('contracargo', 'Un comprador reclamó el cobro a su banco',
       'El banco revisa el cobro y decide si le devuelve el dinero al comprador.'),
      ('contracargo_ganado', 'El banco le dio la razón al vendedor', 'Terminó la disputa de un cobro.'),
      ('contracargo_perdido', 'El banco le dio la razón al comprador',
       'Terminó la disputa de un cobro. El dinero regresa al comprador.'),
      ('reclamo_abierto', 'Un comprador abrió un reclamo', 'El comprador dice que hubo un problema con su compra.'),
      ('evento_atascado', 'Un aviso del procesador no se pudo leer',
       'VICINO lo intentó muchas veces y lo dejó de intentar. Alguna orden puede tener un estado viejo, y puede haber más avisos así.'),
      ('trabajador_sin_latido', 'El proceso automático de pagos no responde',
       'Es el que cancela lo vencido y reintenta los cobros. Lleva más de 5 minutos sin dar señal.'),
      ('inconsistencia', 'VICINO y el procesador no coinciden',
       'El estado del pago en el procesador no corresponde con el de la orden en VICINO.'),
      ('vencimiento_fallido', 'Una orden vencida no se pudo cerrar',
       'Se acabó su plazo, pero el sistema no pudo cancelarla. El monto puede seguir apartado. El sistema lo sigue intentando.'),
      ('aviso_fallido', 'Faltó un aviso de un pago',
       'El pago siguió su curso, pero uno de sus avisos no se pudo mandar. El sistema no lo vuelve a intentar.')
    ) t(cual, titulo, paso) WHERE t.cual = v_cual;

  FOR v_para IN SELECT DISTINCT ur.user_id FROM public.user_roles ur WHERE ur.role::text = 'admin' LOOP
    BEGIN
      PERFORM public.pagos_avisar_a(v_para, 'alerta_de_pago',
        coalesce(v_titulo, 'Hay una alerta nueva de pagos'), coalesce(v_paso, 'Ábrela para ver qué pasó y qué hacer.'),
        jsonb_build_object('alerta_id', NEW.id), 'pago-alerta');
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'pagos_avisar_de_alerta: la alerta % no le llego a un admin (%)', NEW.id, SQLSTATE;
    END;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'pagos_avisar_de_alerta: la alerta % no le llego a nadie (%)', NEW.id, SQLSTATE;
  RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER pagos_avisar_de_alerta
  AFTER INSERT ON public.pagos_alertas
  FOR EACH ROW EXECUTE FUNCTION public.pagos_avisar_de_alerta();

-- La primera, con los permisos de siempre: la pregunta la regla, con el rol de quien quiere quitar la foto.
REVOKE ALL ON FUNCTION public.ruta_de_chat_referenciada(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ruta_de_chat_referenciada(text) TO authenticated;
REVOKE ALL ON FUNCTION public.pagos_avisar_de_alerta() FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.ruta_de_chat_referenciada(text)', 'd83632f4e71a1567149d8c3bce7b28c0', true),
      ('public.pagos_avisar_de_alerta()', 'cb415d151d6fd50df721f2e1f9c3ddcd', false)
    ) t(funcion, ahora, con_sesion)
  LOOP
    -- El md5 también dice que los acentos llegaron bien. Corren como su dueño: el de las tablas, a quien RLS no le
    -- esconde filas.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.funcion::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
                      AND md5(replace(p.prosrc, chr(13), '')) = v.ahora
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.ordenes_reclamos'::regclass)
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c
                                         WHERE c.oid = 'public.messages'::regclass))
       OR has_function_privilege('anon', v.funcion, 'EXECUTE')
       OR has_function_privilege('authenticated', v.funcion, 'EXECUTE') IS DISTINCT FROM v.con_sesion THEN
      RAISE EXCEPTION 'pagos: % no quedo como debe', v.funcion;
    END IF;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
