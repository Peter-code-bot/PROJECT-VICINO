-- Mensajes: valida el tope de 2000 caracteres de messages.texto.
--
-- 20261214004500 creo messages_texto_hasta_2000, CHECK (char_length(texto)
-- <= 2000), como NOT VALID para no recorrer la tabla con el candado ACCESS
-- EXCLUSIVE puesto, y dejo el VALIDATE para esta migracion. El tope ya se
-- exige en cada INSERT y UPDATE desde entonces: validarlo solo revisa las
-- filas de antes y marca el CHECK como valido (pg_constraint.convalidated).
--
-- No deberia fallar: 20261214004500 se nego a aplicarse si habia algun texto
-- de mas de 2000, y desde entonces no puede entrar ninguno. Aun asi, antes de
-- aplicarla se corre scripts/sql/medir-largo-y-ritmo-de-mensajes.sql y la
-- fila 10 tiene que dar 0. Si alguna fila no cumple, el VALIDATE falla con
-- 23514 y la migracion no cambia nada.
--
-- Candado: VALIDATE CONSTRAINT toma SHARE UPDATE EXCLUSIVE, que no frena las
-- lecturas ni los INSERT y UPDATE del chat. Choca con los cambios de esquema
-- de messages (ALTER TABLE, CREATE INDEX, CREATE TRIGGER) y con su VACUUM o
-- ANALYZE. Si no llega en 5 s, la migracion falla sin cambiar nada y se
-- reintenta. El recorrido tarda lo que tarda leer la tabla (su tamano sale en
-- la fila 3 de la medicion).
--
-- Idempotente: con el CHECK ya validado no hace nada, ni siquiera toma el
-- candado. Se niega si falta el CHECK, y no valida un CHECK con ese nombre
-- cuya condicion no sea la de 20261214004500.
--
-- Sin BEGIN/COMMIT propio: scripts/apply-migration.mjs envuelve el archivo y
-- su fila del ledger en una sola transaccion. Se prueba en
-- scripts/test-mensajes-largo-y-ritmo-sql.ts.
-- Reversion: docs/rollback/20261214011500_mensajes_validar_tope_de_largo_rollback.sql

SET LOCAL lock_timeout = '5s';

DO $validar$
DECLARE
  v_condicion text;
  v_validado boolean;
BEGIN
  SELECT pg_catalog.pg_get_expr(co.conbin, co.conrelid), co.convalidated
    INTO v_condicion, v_validado
    FROM pg_catalog.pg_constraint co
   WHERE co.conrelid = 'public.messages'::regclass
     AND co.conname = 'messages_texto_hasta_2000'
     AND co.contype = 'c';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'falta el CHECK messages_texto_hasta_2000 de messages: hay que aplicar antes 20261214004500';
  END IF;
  IF v_validado THEN
    RETURN;  -- ya validado: nada que hacer, ni candado que pedir
  END IF;
  IF v_condicion IS DISTINCT FROM '(char_length(texto) <= 2000)' THEN
    RAISE EXCEPTION 'messages_texto_hasta_2000 no es el tope de 20261214004500: su condicion es %', v_condicion;
  END IF;

  ALTER TABLE public.messages VALIDATE CONSTRAINT messages_texto_hasta_2000;
END;
$validar$;

-- ---------------------------------------------------------------------------
-- Verificacion: si el CHECK no quedo validado, la migracion entera se revierte
-- ---------------------------------------------------------------------------
DO $verificacion$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.messages'::regclass
                    AND conname = 'messages_texto_hasta_2000'
                    AND contype = 'c'
                    AND convalidated) THEN
    RAISE EXCEPTION 'messages_texto_hasta_2000 no quedo validado';
  END IF;
END;
$verificacion$;
