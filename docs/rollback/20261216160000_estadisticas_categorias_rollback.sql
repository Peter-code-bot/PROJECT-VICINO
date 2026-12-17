BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS interacciones_categoria_publicada ON actividad_panel_privada.interacciones_eventos;
DROP FUNCTION IF EXISTS actividad_panel_privada.categoria_de_publicacion();
DROP FUNCTION IF EXISTS public.registrar_busqueda_categoria_panel(text, uuid);
DROP FUNCTION IF EXISTS public.obtener_estadisticas_categorias();

-- Conservar los eventos históricos y los datos sujetos a la purga existente.
COMMIT;
