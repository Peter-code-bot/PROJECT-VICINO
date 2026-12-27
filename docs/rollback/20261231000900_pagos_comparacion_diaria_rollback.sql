-- Reversión de 20261231000900_pagos_comparacion_diaria. Se corre a mano, como postgres.
--
-- Deja de compararse cada día y se pierde cuándo se comparó cada orden. pagos_revisar_latido y pagos_avisar_de_alerta
-- vuelven a sus cuerpos de 20261217090600 y 20261231000500. Las alertas ya abiertas se quedan, y también lo que la
-- comparación haya aplicado: eran hechos del procesador. Ni la web ni las funciones se tocan: el trabajador, sin estas
-- funciones, no compara y lo demás corre igual.
--
-- Sin BEGIN/COMMIT a propósito: scripts/test-pago-al-recibir-sql.ts la corre dentro de su propia transacción. Fuera de
-- las pruebas va siempre envuelta en BEGIN; ... COMMIT;, con la fila 20261231000900 de
-- supabase_migrations.schema_migrations quitada en la misma transacción: sin eso la migración no se puede volver a
-- aplicar con scripts/apply-migration.mjs.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.pagos_revisar_latido()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ultimo timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.pagos_cuentas_vendedor cv WHERE cv.habilitado_piloto) THEN
    RETURN;
  END IF;
  SELECT l.ultimo_at INTO v_ultimo FROM public.pagos_latido l WHERE l.id;
  IF v_ultimo IS NULL OR v_ultimo < now() - interval '5 minutes' THEN
    PERFORM public.pagos_alertar('trabajador_sin_latido', NULL, NULL,
      jsonb_build_object('ultimo_at', v_ultimo));
  END IF;
END
$$;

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

DROP FUNCTION IF EXISTS public.pagos_anotar_comparacion(uuid, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.pagos_tomar_comparaciones(integer);
DROP FUNCTION IF EXISTS public.pagos_por_comparar();
ALTER TABLE public.ordenes_pago DROP COLUMN IF EXISTS comparada_at, DROP COLUMN IF EXISTS comparacion_tomada_at;

NOTIFY pgrst, 'reload schema';
