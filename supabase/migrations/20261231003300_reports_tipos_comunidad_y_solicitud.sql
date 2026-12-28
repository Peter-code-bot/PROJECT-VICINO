-- Dos valores nuevos en lo que se puede reportar: 'community' (una comunidad entera) y 'purchase_request' (una solicitud).
--
-- Va sola y justo antes de 20261231003400_reportar_comunidad_y_solicitud: Postgres no deja usar un valor nuevo de un enum en
-- la transacción que lo crea (lo mismo que 20261221203500 con 'community_event'). Hasta aplicar esa otra nadie puede reportar
-- con ellos: vicino_guard.reporte_con_contenido rechaza un tipo sin regla.
--
-- No tiene reversión: Postgres no quita valores de un enum. Sin usar no cambian nada.
-- La web de hoy funciona igual con ella.
-- Prueba: scripts/test-reportar-comunidad-y-solicitud-sql.ts
-- Se puede repetir.

ALTER TYPE public.report_target_type ADD VALUE IF NOT EXISTS 'community';
ALTER TYPE public.report_target_type ADD VALUE IF NOT EXISTS 'purchase_request';
