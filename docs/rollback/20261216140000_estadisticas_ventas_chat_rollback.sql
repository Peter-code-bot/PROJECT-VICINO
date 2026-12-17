-- Retira la consulta y restaura el validador anterior. Conserva los eventos almacenados.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.obtener_estadisticas_ventas_chat();

-- El cliente anterior entiende códigos genéricos de la misma sección.
-- Conservar las filas y el código preciso para la reaplicación.
LOCK TABLE actividad_panel_privada.interacciones_eventos IN SHARE ROW EXCLUSIVE MODE;
UPDATE actividad_panel_privada.interacciones_eventos
SET evento_original_estadisticas = evento,
    evento = split_part(evento, ':', 1) || ':control_' || left(md5(evento), 8)
WHERE actividad_panel_privada.interacciones_evento_de_estadisticas(evento);

CREATE OR REPLACE FUNCTION actividad_panel_privada.interacciones_evento_valido(codigo text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT codigo = ANY (actividad_panel_privada.interacciones_codigos())
    OR codigo = 'publicar:publicacion_creada'
    OR codigo COLLATE "C" ~ '\A(inicio|siguiendo|tienda|ficha|buscar|solicitudes|comunidades|chat|publicar|ventas|perfil|mapa|favoritos|actividad|configuracion|otras):(vista|menu|publicar|comprar|mensaje|enviar_mensaje|publicar_solicitud|publicar_comunidad|guardar|compartir|cerrar|filtro|seguir|(boton|enlace|control)_[0-9a-f]{8})\Z';
$$;

COMMIT;
