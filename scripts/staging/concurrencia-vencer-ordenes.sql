-- Ensayo STAGING de concurrencia de vencer_ordenes (20261222120000): una orden en uso no detiene la vuelta y
-- dos vueltas a la vez no se estorban. La suite usa PGlite, que tiene una sola conexion.
--
-- Para DESPUES de aplicar esa migracion en STAGING (nunca en produccion). Se corre por secciones, como postgres,
-- en el SQL Editor: PREPARAR; luego, por cada caso, su seccion A en una pestana y B en otra antes de 20 s; al
-- final LIMPIAR. No hay ids que pegar: todo se halla por el correo de las cuentas y la cuenta de cobro.
--
-- Las dos ordenes se guardan con el plazo en el futuro, asi que el cron de staging no las toca. B las pone
-- vencidas dentro de su transaccion y A y B terminan en ROLLBACK: no queda bitacora y LIMPIAR puede borrarlas.
--
--   Caso            Orden 1          Orden 2     Tarda
--   B sin A         expirada         expirada    menos de 1 s
--   A1 y B          pendiente_pago   expirada    menos de 1 s
--   A2 y B          pendiente_pago   expirada    menos de 1 s
--   A3 y B          pendiente_pago   pendiente_pago, "expiradas": 0, menos de 1 s


-- ===========================================================================
-- PREPARAR (se confirma): dos parejas, cada una con su chat, su venta y su orden
-- ===========================================================================
BEGIN;
DO $preparar$
DECLARE
  n           integer;
  v_id        uuid;
  v_comprador uuid;
  v_vendedor  uuid;
  v_producto  uuid;
  v_chat      uuid;
  v_venta     uuid;
BEGIN
  FOR n IN 1..2 LOOP
    v_comprador := gen_random_uuid();
    v_vendedor := gen_random_uuid();
    FOREACH v_id IN ARRAY ARRAY[v_comprador, v_vendedor] LOOP
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                              raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      VALUES (v_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
              'ensayo-vencer-' || v_id || '@example.invalid', '', now(),
              '{"provider":"email","providers":["email"]}', '{"full_name":"Cuenta de ensayo"}', now(), now());
    END LOOP;
    INSERT INTO public.products_services (creador_id, titulo, descripcion, tipo, categoria, precio)
    VALUES (v_vendedor, 'Producto de ensayo', 'Ensayo de vencimientos', 'producto', 'hogar', 150)
    RETURNING id INTO v_producto;
    INSERT INTO public.chats (comprador_id, vendedor_id) VALUES (v_comprador, v_vendedor) RETURNING id INTO v_chat;
    INSERT INTO public.sale_confirmations
      (product_id, buyer_id, seller_id, chat_id, initiated_by, precio_acordado, tipo_entrega)
    VALUES (v_producto, v_comprador, v_vendedor, v_chat, v_vendedor, 150, 'pickup')
    RETURNING id INTO v_venta;
    PERFORM set_config('vicino.pagos_sistema', 'on', true);
    UPDATE public.sale_confirmations SET modo_cobro = 'protegido' WHERE id = v_venta;
    PERFORM set_config('vicino.pagos_sistema', 'off', true);
    INSERT INTO public.ordenes_pago
      (sale_confirmation_id, buyer_id, seller_id, chat_id, proveedor, cuenta_externa_id, clase_plazo,
       monto_producto, monto_autorizado, pagar_antes_de)
    VALUES (v_venta, v_comprador, v_vendedor, v_chat, 'falso', 'acct_ensayo_vencer_' || n, 'general',
            15000, 15000, now() + interval '1 day');
  END LOOP;
END
$preparar$;
SELECT cuenta_externa_id AS orden, estado FROM public.ordenes_pago
 WHERE cuenta_externa_id LIKE 'acct\_ensayo\_vencer\_%' ORDER BY 1;
COMMIT;


-- ===========================================================================
-- A1: el chat de la orden 1 esta en uso durante 20 s
-- ===========================================================================
BEGIN;
SELECT c.id FROM public.chats c JOIN public.ordenes_pago o ON o.chat_id = c.id
 WHERE o.cuenta_externa_id = 'acct_ensayo_vencer_1' FOR UPDATE OF c;
SELECT pg_sleep(20);
ROLLBACK;


-- ===========================================================================
-- A2: otra orden del vendedor 1 esta en uso durante 20 s
-- ===========================================================================
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('pagos:vendedor:' || o.seller_id::text, 0))
  FROM public.ordenes_pago o WHERE o.cuenta_externa_id = 'acct_ensayo_vencer_1';
SELECT pg_sleep(20);
ROLLBACK;


-- ===========================================================================
-- A3: otra vuelta de vencer_ordenes esta en curso durante 20 s
-- ===========================================================================
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('pagos:vencer', 0));
SELECT pg_sleep(20);
ROLLBACK;


-- ===========================================================================
-- B: vence las dos ordenes y corre la vuelta como la corre el trabajador
-- ===========================================================================
BEGIN;
UPDATE public.ordenes_pago SET pagar_antes_de = now() - interval '1 hour'
 WHERE cuenta_externa_id LIKE 'acct\_ensayo\_vencer\_%';
SELECT set_config('request.jwt.claim.role', 'service_role', true),
       set_config('request.jwt.claims', '{"role":"service_role"}', true),
       set_config('ensayo.inicio', clock_timestamp()::text, true);
SET LOCAL ROLE service_role;
SELECT set_config('ensayo.vuelta', public.vencer_ordenes()::text, true);
RESET ROLE;
SELECT o.cuenta_externa_id AS orden, o.estado, current_setting('ensayo.vuelta') AS vuelta,
       clock_timestamp() - current_setting('ensayo.inicio')::timestamptz AS tardo
  FROM public.ordenes_pago o
 WHERE o.cuenta_externa_id LIKE 'acct\_ensayo\_vencer\_%' ORDER BY 1;
ROLLBACK;


-- ===========================================================================
-- LIMPIAR (se confirma): borra lo que creo PREPARAR
-- ===========================================================================
BEGIN;
DELETE FROM public.ordenes_pago WHERE cuenta_externa_id LIKE 'acct\_ensayo\_vencer\_%';
DELETE FROM public.sale_confirmations s USING auth.users u
 WHERE u.id = s.buyer_id AND u.email LIKE 'ensayo-vencer-%@example.invalid';
DELETE FROM public.chats c USING auth.users u
 WHERE u.id = c.comprador_id AND u.email LIKE 'ensayo-vencer-%@example.invalid';
DELETE FROM public.products_services p USING auth.users u
 WHERE u.id = p.creador_id AND u.email LIKE 'ensayo-vencer-%@example.invalid';
DELETE FROM auth.users WHERE email LIKE 'ensayo-vencer-%@example.invalid';
SELECT (SELECT count(*) FROM auth.users WHERE email LIKE 'ensayo-vencer-%@example.invalid') AS cuentas_que_quedan,
       (SELECT count(*) FROM public.ordenes_pago WHERE cuenta_externa_id LIKE 'acct\_ensayo\_vencer\_%') AS ordenes_que_quedan;
COMMIT;
