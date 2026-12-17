-- Reversión de Fase 2 de Estadísticas. Conserva eventos almacenados de los 19 controles nuevos.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.obtener_respuesta_consultas_panel();
DROP FUNCTION IF EXISTS public.obtener_estadisticas_dominio_panel();

LOCK TABLE actividad_panel_privada.interacciones_eventos IN SHARE ROW EXCLUSIVE MODE;
UPDATE actividad_panel_privada.interacciones_eventos
SET evento_original_estadisticas = evento,
    evento = split_part(evento, ':', 1) || ':control_' || left(md5(evento), 8)
WHERE evento COLLATE "C" ~ '\Ainicio:(ir_solicitudes|ir_comunidades)\Z'
   OR evento COLLATE "C" ~ '\Asolicitudes:(abrir_crear_solicitud|abrir_oferta|enviar_oferta|aceptar_y_chatear)\Z'
   OR evento COLLATE "C" ~ '\Acomunidades:(crear_invitacion|copiar_invitacion|whatsapp_invitacion|qr_invitacion|revocar_invitacion|asistir_evento|quitar_asistencia_evento|como_llegar_evento|calendario_evento|crear_evento|editar_evento|cancelar_evento|ver_asistentes_evento)\Z';

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_de_estadisticas(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo COLLATE "C" ~ '\Achat:(abrir_confirmacion_venta|enviar_propuesta_venta|aceptar_intencion_venta|rechazar_intencion_compra|confirmar_comprador|confirmar_vendedor|cancelar_operacion|proponer_condiciones_venta)\Z'
    OR codigo COLLATE "C" ~ '\Acomunidades:(comentar_comunidad|reaccion_comunidad|publicar_post_comunidad)\Z'
    OR codigo COLLATE "C" ~ '\Ainicio:explorar_mapa\Z'
    OR codigo COLLATE "C" ~ '\Amapa:(limpiar_busqueda|ver_busqueda|ver_zonas|ocultar_zonas|seleccionar_zona|ver_area)\Z';
$$;

COMMIT;
