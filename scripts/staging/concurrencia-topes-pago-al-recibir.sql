-- Ensayo STAGING de concurrencia de Pago al recibir: dos compradores crean a
-- la vez una orden con el mismo vendedor. crear_orden_protegida toma la llave
-- pagos:vendedor:<id> antes de contar los topes del vendedor, asi que la
-- segunda espera a que la primera termine (T-07 de
-- openspec/changes/2026-12-06-pago-al-recibir/tasks.md).
--
-- Para DESPUES de aplicar 20261206120000..20261206120600 en STAGING (nunca en
-- produccion). Se corre por secciones, como postgres, en el SQL Editor:
-- PREPARAR en una pestana; A, B y C en tres pestanas abiertas a la vez; al
-- final LIMPIAR. Los ids se pegan en cada pestana en lugar de los marcadores
-- (<uuid-vendedor>, <uuid-comprador-1>, <uuid-comprador-2>, <uuid-producto-1>,
-- <uuid-producto-2>): este archivo no lleva ids reales. Los dos productos son
-- del vendedor, tipo 'producto', disponibles y de una categoria permitida.
-- Si un marcador queda sin reemplazar, el cast a uuid falla.


-- ===========================================================================
-- PREPARAR (se confirma: deja la cuenta del piloto y dos ventas pendientes)
-- ===========================================================================
BEGIN;

-- Cuenta del piloto con proveedor 'falso'. Si el vendedor ya tiene fila, no
-- se toca: tiene que estar activa, poder cobrar y estar habilitada.
INSERT INTO public.pagos_cuentas_vendedor
  (user_id, proveedor, cuenta_externa_id, estado, puede_cobrar, habilitado_piloto, ventas_protegidas_ok)
VALUES ('<uuid-vendedor>'::uuid, 'falso', 'acct_ensayo_concurrencia_' || replace(gen_random_uuid()::text, '-', ''),
        'activa', true, true, 5)
ON CONFLICT (user_id) DO NOTHING;

DO $revisar$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.pagos_cuentas_vendedor cv
                  WHERE cv.user_id = '<uuid-vendedor>'::uuid AND cv.estado = 'activa'
                    AND cv.puede_cobrar AND cv.habilitado_piloto AND cv.cuenta_externa_id IS NOT NULL) THEN
    RAISE EXCEPTION 'CONCURRENCIA: la cuenta del vendedor no esta lista para cobrar';
  END IF;
END
$revisar$;

-- Dos ventas pendientes, una por comprador, marcadas en notas para hallarlas.
INSERT INTO public.sale_confirmations
  (product_id, buyer_id, seller_id, chat_id, initiated_by, precio_acordado, tipo_entrega, notas)
VALUES
  ('<uuid-producto-1>'::uuid, '<uuid-comprador-1>'::uuid, '<uuid-vendedor>'::uuid, NULL,
   '<uuid-vendedor>'::uuid, 150, 'pickup', 'ensayo concurrencia pagos'),
  ('<uuid-producto-2>'::uuid, '<uuid-comprador-2>'::uuid, '<uuid-vendedor>'::uuid, NULL,
   '<uuid-vendedor>'::uuid, 150, 'pickup', 'ensayo concurrencia pagos')
RETURNING id, buyer_id;

COMMIT;


-- ===========================================================================
-- PESTANA A (comprador 1): toma la llave del vendedor y la tiene 20 s
-- ===========================================================================
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '<uuid-comprador-1>', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"<uuid-comprador-1>","role":"authenticated"}', true);
SELECT clock_timestamp() AS inicio_a,
       public.crear_orden_protegida((SELECT s.id FROM public.sale_confirmations s
                                      WHERE s.buyer_id = '<uuid-comprador-1>'::uuid
                                        AND s.seller_id = '<uuid-vendedor>'::uuid
                                        AND s.notas = 'ensayo concurrencia pagos'
                                        AND s.status = 'pending_confirmation')) AS orden_a;
SELECT pg_sleep(20);
ROLLBACK;


-- ===========================================================================
-- PESTANA B (comprador 2): lanzar antes de que A cumpla 20 s. Debe tardar
-- 15 s o mas: espera la llave pagos:vendedor:<id> que tiene A.
-- ===========================================================================
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '<uuid-comprador-2>', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"<uuid-comprador-2>","role":"authenticated"}', true);
SELECT clock_timestamp() AS inicio_b;
SELECT public.crear_orden_protegida((SELECT s.id FROM public.sale_confirmations s
                                      WHERE s.buyer_id = '<uuid-comprador-2>'::uuid
                                        AND s.seller_id = '<uuid-vendedor>'::uuid
                                        AND s.notas = 'ensayo concurrencia pagos'
                                        AND s.status = 'pending_confirmation')) AS orden_b,
       clock_timestamp() AS fin_b;
-- Esperado: fin_b - inicio_b >= 15 s.
ROLLBACK;


-- ===========================================================================
-- PESTANA C: mientras B espera. Esperado: 1 (la llave del vendedor que B no
-- tiene). 0 antes de lanzar B o despues de que A termine.
-- ===========================================================================
SELECT count(*) AS llaves_en_espera
  FROM pg_locks
 WHERE locktype = 'advisory' AND NOT granted;


-- ===========================================================================
-- LIMPIAR (se confirma): las dos ventas del ensayo y la cuenta si la creo
-- PREPARAR. A y B terminan en ROLLBACK, asi que no quedan ordenes.
-- ===========================================================================
BEGIN;

DELETE FROM public.sale_confirmations
 WHERE seller_id = '<uuid-vendedor>'::uuid
   AND notas = 'ensayo concurrencia pagos'
   AND NOT EXISTS (SELECT 1 FROM public.ordenes_pago o WHERE o.sale_confirmation_id = sale_confirmations.id);

DELETE FROM public.pagos_cuentas_vendedor
 WHERE user_id = '<uuid-vendedor>'::uuid
   AND cuenta_externa_id LIKE 'acct\_ensayo\_concurrencia\_%'
   AND NOT EXISTS (SELECT 1 FROM public.ordenes_pago o WHERE o.seller_id = '<uuid-vendedor>'::uuid);

SELECT count(*) AS ventas_del_ensayo_que_quedan
  FROM public.sale_confirmations
 WHERE notas = 'ensayo concurrencia pagos';

COMMIT;
