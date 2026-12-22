-- Un reporte puede apuntar a un evento de comunidad: valor 'community_event'.
--
-- Va sola y justo antes de 20261221203600_moderacion_de_eventos: Postgres no deja
-- usar un valor nuevo de un enum en la transaccion que lo crea (lo mismo que
-- 20260912210000 con 'community_post'). Hasta aplicar esa otra, nadie puede
-- reportar un evento: la politica de reports solo admite los tipos que tienen
-- regla (20261221201500).
--
-- No tiene reversion: Postgres no quita valores de un enum. El valor sin usar
-- no cambia nada.
--
-- apps/web/types/database.types.ts lleva este valor en el mismo cambio que la
-- app; su comprobacion en CI compara con produccion, asi que sale en rojo hasta
-- aplicar esta migracion alli.
--
-- Prueba: scripts/test-moderacion-de-eventos-sql.ts
-- Idempotente.

alter type public.report_target_type add value if not exists 'community_event';
