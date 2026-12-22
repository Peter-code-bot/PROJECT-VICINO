-- Perfiles: tope de largo en los textos que escribe el usuario.
--
-- La base hace cumplir los topes que la app ya valida
-- (packages/shared/src/validators/profile.ts), por cualquier camino que escriba
-- un perfil: los RPC del perfil y del onboarding, el UPDATE directo de foto y
-- fcm_token, y el alta, que copia el nombre y la foto de la metadata de la
-- cuenta. El INSERT de la fila propia ya no es un camino: lo quito
-- 20261214014119.
-- El nombre publico tambien se copia en los avisos de compra y venta, que van a
-- messages.texto con su propio tope (2000, 20261214004500).
-- Se prueba en scripts/test-perfiles-largo-de-textos-sql.ts; contra produccion
-- se mide con scripts/sql/medir-largo-de-textos-de-perfiles.sql.
--
-- Topes: los de la app, o con margen donde la app no limita. char_length
-- cuenta caracteres y la app cuenta unidades UTF-16 (un emoji vale 2 alli),
-- asi que la base nunca rechaza lo que la app acepta.
--   nombre y nombre_negocio 100; bio 500; descripcion_negocio 1000;
--   metodos_pago_aceptados 500; ubicacion 200: los de zod.
--   display_name 100, como nombre: hoy la app no lo escribe.
--   telefono 30: zod pide 15; el margen cubre lada y espacios.
--   categoria_negocio y seller_type 50: valores de lista de menos de 25.
--   foto 2048, como imagen_principal de publicaciones: zod pide 500, y el
--   margen cubre el avatar que manda un proveedor OAuth en el alta.
--   fcm_token 2048: el token mide unos 160, y su indice btree
--   (idx_profiles_fcm_token) no admite uno de mucho mas de 2700 bytes.
-- Valen para todos los roles, tambien service_role y los RPC SECURITY DEFINER.
-- NULL pasa, como en todo CHECK.
-- Fuera, a proposito: username, que ya tiene profiles_username_formato; las
-- redes del negocio, que ya tienen su CHECK; y email y user_id, que pone el
-- alta (el correo de auth.users y el codigo de generate_user_id).
--
-- Van NOT VALID, como los topes de messages y de products_services, pero un
-- CHECK NOT VALID tambien se exige en cada UPDATE de una fila vieja, aunque
-- toque otra columna: ese perfil ya no podria actualizarse, ni siquiera su
-- ultima conexion o su token de avisos. Por eso la migracion se niega si alguna
-- fila ya pasa de un tope. Si las hay, hay que decidir antes que hacer con
-- ellas. El VALIDATE puede ir despues, en otra migracion.
--
-- El alta: handle_new_user ahora recorta el nombre a 100 con left() y deja la
-- foto en '' si pasa de 2048 (una URL recortada ya no sirve), en vez de hacer
-- fallar el registro con 23514; GoTrue lo mostraria como "Database error saving
-- new user". Antes de reemplazarla, la migracion comprueba que la funcion viva
-- sea la de 20260714000001 (cuerpo, SECURITY DEFINER y search_path), o ya la de
-- esta migracion si se reaplica, y que la llame un trigger activo de
-- auth.users. Si alguien la cambio fuera del repo, se niega sin tocar nada: hay
-- que partir de esa version. La huella es el md5 del cuerpo con los espacios
-- colapsados, asi que el CRLF que deja el panel no la cambia. Un alta en vuelo
-- justo al aplicar, con un nombre de mas de 100, puede fallar una vez: su
-- trigger ya corria con el cuerpo viejo y espera al candado.
-- Una migracion que redefina handle_new_user despues tiene que conservar los
-- dos recortes, o el tope haria fallar esas altas. La prueba lo revisa en
-- cualquier CREATE FUNCTION de esta carpeta.
--
-- Sin BEGIN/COMMIT propio: scripts/apply-migration.mjs envuelve el archivo y
-- su fila del ledger en una sola transaccion. Idempotente.
-- Reversion: docs/rollback/20261221182000_perfiles_topes_de_largo_rollback.sql

-- profiles queda cerrada desde el principio: entre la revision de abajo y los
-- CHECK no puede entrar una fila larga, y no hay que subir de candado a mitad
-- de camino. Mientras dura, un recorrido de la tabla (fila 3 de la medicion),
-- tambien frena las lecturas de profiles (la ficha, el feed, el chat) y las
-- escrituras en tablas con una FK a profiles. Si el candado no llega en 5 s, la
-- migracion falla sin cambiar nada y se reintenta.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.profiles IN ACCESS EXCLUSIVE MODE;

DO $topes$
DECLARE
  -- Nombre del CHECK y su condicion. La revision y el CHECK usan la misma
  -- condicion, asi que no pueden diferir.
  c_topes CONSTANT text[] := ARRAY[
    ['profiles_nombre_hasta_100',                 'char_length(nombre) <= 100'],
    ['profiles_display_name_hasta_100',           'char_length(display_name) <= 100'],
    ['profiles_nombre_negocio_hasta_100',         'char_length(nombre_negocio) <= 100'],
    ['profiles_bio_hasta_500',                    'char_length(bio) <= 500'],
    ['profiles_descripcion_negocio_hasta_1000',   'char_length(descripcion_negocio) <= 1000'],
    ['profiles_metodos_pago_aceptados_hasta_500', 'char_length(metodos_pago_aceptados) <= 500'],
    ['profiles_ubicacion_hasta_200',              'char_length(ubicacion) <= 200'],
    ['profiles_telefono_hasta_30',                'char_length(telefono) <= 30'],
    ['profiles_categoria_negocio_hasta_50',       'char_length(categoria_negocio) <= 50'],
    ['profiles_seller_type_hasta_50',             'char_length(seller_type) <= 50'],
    ['profiles_foto_hasta_2048',                  'char_length(foto) <= 2048'],
    ['profiles_fcm_token_hasta_2048',             'char_length(fcm_token) <= 2048']
  ];
  -- Huella del cuerpo de handle_new_user: md5 del prosrc con los espacios
  -- colapsados. La misma cuenta da la fila 35 de la medicion.
  c_alta_anterior CONSTANT text := '6a7e518775b74a6e07a7b46dd6dd247b';  -- 20260714000001
  c_alta_nueva    CONSTANT text := '28a174dc4196d2e31ffd410b821dec1b';  -- esta migracion
  v_alta text;
  v_atributos boolean;
  v_conteos bigint[];
  v_fuera text;
  v_faltan text;
BEGIN
  -- Premisa 1: handle_new_user es la version que esta migracion reemplaza,
  -- con sus atributos, y es la que corre en cada alta.
  SELECT md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))),
         p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp']
    INTO v_alta, v_atributos
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = to_regprocedure('public.handle_new_user()');
  IF v_alta IS NULL THEN
    RAISE EXCEPTION 'no existe public.handle_new_user(), el trigger del alta. Esta migracion la reemplaza y no la crea. Ver el encabezado de 20261221182000.';
  END IF;
  IF v_alta NOT IN (c_alta_anterior, c_alta_nueva) OR v_atributos IS NOT TRUE THEN
    RAISE EXCEPTION 'public.handle_new_user() no es la version de 20260714000001 (huella %; SECURITY DEFINER con search_path public, pg_temp: %): alguien la cambio fuera del repo, y hay que partir de esa version. Ver el encabezado de 20261221182000.', v_alta, CASE WHEN v_atributos THEN 'si' ELSE 'no' END;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger AS t
                  WHERE t.tgrelid = 'auth.users'::regclass
                    AND t.tgfoid = 'public.handle_new_user()'::regprocedure
                    AND t.tgenabled IN ('O', 'A')) THEN
    RAISE EXCEPTION 'ningun trigger activo de auth.users llama a public.handle_new_user(): si el perfil lo crea otra funcion, los CHECK harian fallar un alta con textos largos. Ver el encabezado de 20261221182000.';
  END IF;

  -- Premisa 2: ninguna fila pasa de un tope. Un solo recorrido de la tabla; un
  -- CHECK solo rechaza cuando su condicion da false, y aqui tambien.
  EXECUTE format('SELECT ARRAY[%s]::bigint[] FROM public.profiles',
                 (SELECT string_agg(format('count(*) FILTER (WHERE NOT (%s))', c_topes[i][2]), ', ' ORDER BY i)
                    FROM generate_subscripts(c_topes, 1) AS i))
    INTO v_conteos;
  SELECT string_agg(format('%s (%s)', c_topes[i][1], v_conteos[i]), ', ' ORDER BY i)
    INTO v_fuera
    FROM generate_subscripts(c_topes, 1) AS i
   WHERE v_conteos[i] > 0;
  IF v_fuera IS NOT NULL THEN
    RAISE EXCEPTION 'profiles tiene filas por encima del tope en: %. Con el CHECK fallaria cualquier UPDATE de esas filas. Ver el encabezado de 20261221182000.', v_fuera;
  END IF;

  FOR i IN 1 .. array_length(c_topes, 1) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                    WHERE conrelid = 'public.profiles'::regclass
                      AND conname = c_topes[i][1]) THEN
      EXECUTE format('ALTER TABLE public.profiles ADD CONSTRAINT %I CHECK (%s) NOT VALID',
                     c_topes[i][1], c_topes[i][2]);
    END IF;
  END LOOP;

  -- Verificacion: si falta alguno, la migracion entera se revierte.
  SELECT string_agg(c_topes[i][1], ', ' ORDER BY i)
    INTO v_faltan
    FROM generate_subscripts(c_topes, 1) AS i
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                      WHERE conrelid = 'public.profiles'::regclass
                        AND conname = c_topes[i][1] AND contype = 'c');
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'faltan topes de largo en profiles: %', v_faltan;
  END IF;
END;
$topes$;

-- El alta recorta en vez de fallar. Mismos atributos que 20260714000001
-- (SECURITY DEFINER, search_path fijo); CREATE OR REPLACE conserva el dueno,
-- los permisos y el trigger on_auth_user_created.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  -- El nombre del registro, de Google o de Apple llega sin tope: se recorta al
  -- de profiles_nombre_hasta_100 para que el alta nunca falle por largo. Una
  -- URL recortada ya no sirve: si la foto pasa de profiles_foto_hasta_2048, el
  -- perfil nace sin foto, como cuando no la trae.
  INSERT INTO public.profiles (id, email, nombre, foto)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    left(COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''), 100),
    CASE WHEN char_length(NEW.raw_user_meta_data->>'avatar_url') <= 2048
         THEN NEW.raw_user_meta_data->>'avatar_url' ELSE '' END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Verificacion: el cuerpo que quedo es el de c_alta_nueva. Si alguien edita el
-- cuerpo de arriba sin cambiar esa huella, la migracion se revierte aqui y no
-- en la siguiente aplicacion.
DO $alta$
BEGIN
  IF (SELECT md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g')))
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = to_regprocedure('public.handle_new_user()'))
     IS DISTINCT FROM '28a174dc4196d2e31ffd410b821dec1b' THEN
    RAISE EXCEPTION 'handle_new_user no quedo con el cuerpo de 20261221182000: si se cambio el cuerpo, hay que poner su huella nueva en c_alta_nueva, aqui y en la fila 35 de la medicion.';
  END IF;
END;
$alta$;
