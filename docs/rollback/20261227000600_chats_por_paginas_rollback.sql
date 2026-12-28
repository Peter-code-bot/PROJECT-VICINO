-- Reversión de 20261227000600_chats_por_paginas.sql.
-- No hay que publicar nada antes ni después: sin las funciones, la web vuelve sola a traer la lista entera.
-- No toca los chats ni los mensajes.

BEGIN;

DROP FUNCTION public.mis_chats(integer, timestamptz, uuid, timestamptz, uuid[]);
DROP FUNCTION public.mis_chats_sin_leer();
DROP INDEX public.idx_chats_comprador_recientes;
DROP INDEX public.idx_chats_vendedor_recientes;
DROP INDEX public.idx_chats_comprador_pendientes;
DROP INDEX public.idx_chats_vendedor_pendientes;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227000600';

NOTIFY pgrst, 'reload schema';

COMMIT;
