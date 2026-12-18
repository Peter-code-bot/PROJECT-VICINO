-- Bloque alterno de PARAMETROS para scripts/staging/ensayar-pago-al-recibir.sql
-- cuando STAGING no tiene datos (al 17-dic-2026 vicino-staging tiene 2 perfiles
-- y 0 productos). Sustituye el CREATE TEMP TABLE ensayo_parametros ... del
-- ensayo por este bloque completo. Crea un comprador, un vendedor y un producto
-- dentro de la misma transaccion; el ROLLBACK final del ensayo los borra.
-- Solo STAGING. Correo .invalid: no existe ni recibe nada.
CREATE TEMP TABLE ensayo_parametros (comprador uuid, vendedor uuid, producto uuid) ON COMMIT DROP;
DO $ens$
DECLARE
  v_comprador uuid := gen_random_uuid();
  v_vendedor  uuid := gen_random_uuid();
  v_producto  uuid;
  v_id        uuid;
BEGIN
  FOREACH v_id IN ARRAY ARRAY[v_comprador, v_vendedor] LOOP
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'ensayo-' || v_id || '@ensayo.invalid', '', now(),
            '{"provider":"email","providers":["email"]}', '{"full_name":"Cuenta de ensayo"}', now(), now());
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_id) THEN
      RAISE EXCEPTION 'ENSAYO: no se creo el perfil %', v_id;
    END IF;
    UPDATE public.profiles SET is_hidden = false WHERE id = v_id;
  END LOOP;
  INSERT INTO public.products_services (creador_id, titulo, descripcion, tipo, categoria, precio)
  VALUES (v_vendedor, 'Producto de ensayo', 'Ensayo de pago al recibir', 'producto', 'hogar', 150)
  RETURNING id INTO v_producto;
  INSERT INTO ensayo_parametros VALUES (v_comprador, v_vendedor, v_producto);
END $ens$;
