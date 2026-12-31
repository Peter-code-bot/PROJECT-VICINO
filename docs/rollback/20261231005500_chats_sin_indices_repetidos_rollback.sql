-- Revierte 20261231005500_chats_sin_indices_repetidos.sql: vuelve a poner los dos índices, como en 20260320000009. Mientras se
-- crean, chats no recibe escrituras; con su tamaño es un instante. Se puede repetir.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_chats_comprador ON public.chats (comprador_id);
CREATE INDEX IF NOT EXISTS idx_chats_vendedor ON public.chats (vendedor_id);

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231005500';

COMMIT;
