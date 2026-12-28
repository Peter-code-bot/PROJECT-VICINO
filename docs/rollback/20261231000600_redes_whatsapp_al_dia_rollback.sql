-- Reversión de 20261231000600_redes_whatsapp_al_dia.sql.
--
-- Devuelve ingerir_webhook_whatsapp al cuerpo de 20261227000800, y anotar_conexion_de_red y abrir_conexion_de_red a los de
-- 20261228000000. La web funciona igual: no hay orden.
--
-- Lo que llegue a un WhatsApp desconectado se vuelve a guardar: antes conviene quitarle sus avisos en Meta. account_update se
-- vuelve a contar como ignorado.
--
-- Se pierde desde cuándo está fuera de la nube cada número, y la última vez que Meta lo dijo; si se vuelve a aplicar, la
-- revisión de cada día empieza a contar otra vez. El que quedó en «hay que volver a conectarlo» sigue así: su llave ya se tiró.
--
-- Va después de la de 20261231001100, que cambió la primera: con esa puesta se detiene. Y antes que las de 20261227000800 y
-- 20261228000000.
-- Se corre a mano como postgres, entera: el BEGIN y el COMMIT la hacen una sola transacción. Se puede correr dos veces.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Sin ellas, CREATE OR REPLACE las crearía de cero, abiertas a cualquiera. Y si alguna cambió después, se llevaría ese cambio.
DO $antes$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.ingerir_webhook_whatsapp(text,text)',    '58f80accb3c8714025471ead2a1ad0dd', 'a04cd3a10af6ae84425d0b1d1ce52543'),
      ('public.anotar_conexion_de_red(uuid,text)',      '042e2568b6676cf8bac9ded7a173f94d', '0fe3fa46d6fab96c5c02b7e343e46ac2'),
      ('public.abrir_conexion_de_red(text,text,text)',  'aa51f9a16a2d5cba09c10c8b86e13e7a', '9db298199e1480cee98889043978f900')
    ) t(funcion, vigente, anterior)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.anterior THEN
      RAISE EXCEPTION 'El cuerpo vivo de % no es el que dejó la migración (md5 %). No se revierte nada.', v.funcion, coalesce(v_md5, 'no está');
    END IF;
  END LOOP;
END
$antes$;

CREATE OR REPLACE FUNCTION public.ingerir_webhook_whatsapp(
  p_firma  TEXT,
  p_cuerpo TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '8s'
AS $$
DECLARE
  c_ceros     CONSTANT JSONB := '{"duplicado":false,"nuevos":0,"ecos":0,"editados":0,"eliminados":0,"estados":0,"estados_sin_mensaje":0,"sin_canal":0,"ignorados":0,"fallidos":0}';
  v_secreto   TEXT;
  v_firma     TEXT;
  v_esperada  TEXT;
  v_huella    TEXT;
  v_cuerpo    JSONB;
  v_evento_id UUID;
  v_entry     JSONB;
  v_change    JSONB;
  v_value     JSONB;
  v_phone     TEXT;
  v_canal     RECORD;
  v_listas    TEXT[];
  v_lista     TEXT;
  v_dato      JSONB;
  v_que       TEXT;
  v_cuentas   TEXT[] := '{}';
  v_codigo    TEXT;
  v_resultado JSONB;
BEGIN
  -- 4.1 Firma. Un fallo de firma es P0401 (codigo propio de este repo): la
  -- ruta lo traduce a 401. El 42501 queda reservado para un fallo de
  -- privilegios de verdad (perder el acceso al Vault o a pgcrypto), que la
  -- ruta reporta a Sentry como 500 para que Meta reintente y alguien lo vea.
  IF p_firma IS NULL OR p_cuerpo IS NULL THEN
    RAISE EXCEPTION 'Falta la firma o el cuerpo.' USING ERRCODE = 'P0401';
  END IF;

  v_firma := lower(btrim(p_firma));
  IF v_firma LIKE 'sha256=%' THEN
    v_firma := substr(v_firma, 8);
  END IF;
  IF v_firma !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Firma mal formada.' USING ERRCODE = 'P0401';
  END IF;

  -- Meta documenta 3 MB como tamano maximo de un aviso (puede traer hasta
  -- 1000 cambios agrupados). La ruta aplica el mismo tope antes de llamar.
  IF octet_length(p_cuerpo) > 3145728 THEN
    RAISE EXCEPTION 'Cuerpo demasiado grande.' USING ERRCODE = '22023';
  END IF;

  SELECT decrypted_secret
    INTO v_secreto
    FROM vault.decrypted_secrets
   WHERE name = 'whatsapp_app_secret'
   ORDER BY created_at DESC
   LIMIT 1;

  IF v_secreto IS NULL OR v_secreto = '' THEN
    RAISE EXCEPTION 'Falta el secreto whatsapp_app_secret en el Vault.' USING ERRCODE = '55000';
  END IF;

  v_esperada := encode(
    extensions.hmac(convert_to(p_cuerpo, 'UTF8'), convert_to(v_secreto, 'UTF8'), 'sha256'),
    'hex'
  );

  -- Se comparan los resumenes de las dos firmas, no las firmas: asi el tiempo
  -- de la comparacion no depende de cuantos caracteres acerto quien la mando.
  IF sha256(convert_to(v_esperada, 'UTF8')) <> sha256(convert_to(v_firma, 'UTF8')) THEN
    RAISE EXCEPTION 'La firma no coincide.' USING ERRCODE = 'P0401';
  END IF;

  -- 4.2 Cuerpo. jsonb no admite dos cosas que JSON si: U+0000 y medio emoji (un
  -- texto cortado a la mitad). Si el cast falla, se quitan esos escapes y se
  -- reintenta; \1 devuelve lo que se queda: la barra escapada y el emoji entero.
  -- La firma y la huella son del cuerpo crudo, asi que esto no las cambia.
  BEGIN
    v_cuerpo := p_cuerpo::jsonb;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      v_cuerpo := regexp_replace(p_cuerpo,
        '(\\\\|\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2})|\\u[dD][89a-fA-F][0-9a-fA-F]{2}|\\u0000',
        '\1', 'g')::jsonb;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'El cuerpo no es JSON valido.' USING ERRCODE = '22023';
    END;
  END;

  IF jsonb_typeof(v_cuerpo) <> 'object'
     OR v_cuerpo->>'object' IS DISTINCT FROM 'whatsapp_business_account' THEN
    RETURN c_ceros || '{"ignorados":1}';
  END IF;

  -- 4.3 Idempotencia: el mismo cuerpo, una sola vez.
  v_huella := encode(sha256(convert_to(p_cuerpo, 'UTF8')), 'hex');

  INSERT INTO public.eventos_webhook_whatsapp (huella, cuerpo)
  VALUES (v_huella, v_cuerpo)
  ON CONFLICT (huella) DO NOTHING
  RETURNING id INTO v_evento_id;

  IF v_evento_id IS NULL THEN
    RETURN c_ceros || '{"duplicado":true}';
  END IF;

  -- Un solo cerrojo para todos los avisos. Uno por numero permitiria que dos
  -- avisos con varios numeros en distinto orden se bloquearan entre si
  -- (40P01); con el volumen de un webhook (segundos entre avisos) este
  -- cerrojo unico no cuesta nada y no puede abrazarse.
  PERFORM pg_advisory_xact_lock(hashtext('whatsapp:webhook'));

  -- 4.4 Recorrer entry[].changes[].value. En v_cuentas va lo que dejo cada evento.
  IF jsonb_typeof(v_cuerpo->'entry') IS DISTINCT FROM 'array' THEN
    v_cuentas := array_append(v_cuentas, 'ignorados');
  ELSE
  FOR v_entry IN SELECT e FROM jsonb_array_elements(v_cuerpo->'entry') AS t(e) LOOP
    IF jsonb_typeof(v_entry->'changes') IS DISTINCT FROM 'array' THEN
      v_cuentas := array_append(v_cuentas, 'ignorados');
      CONTINUE;
    END IF;

    FOR v_change IN SELECT c FROM jsonb_array_elements(v_entry->'changes') AS t(c) LOOP
      v_value  := v_change->'value';
      v_phone  := v_value->'metadata'->>'phone_number_id';
      v_listas := CASE v_change->>'field'
                    WHEN 'messages'           THEN ARRAY['messages', 'statuses']
                    WHEN 'smb_message_echoes' THEN ARRAY['message_echoes']
                  END;

      -- Un campo que no conocemos, o sin numero: se cuenta y se sigue con los demas.
      IF v_listas IS NULL OR v_phone IS NULL OR v_phone !~ '^[0-9]{5,32}$' THEN
        v_cuentas := array_append(v_cuentas, 'ignorados');
        CONTINUE;
      END IF;

      -- Sin filtro por estado: un numero pausado sigue recibiendo. La pausa
      -- solo impide responder (preparar_envio_whatsapp). Lo que llegue a un
      -- numero pausado no puede perderse: Meta no lo volveria a mandar.
      SELECT id, negocio_id
        INTO v_canal
        FROM public.canales_whatsapp
       WHERE phone_number_id = v_phone;

      IF NOT FOUND THEN
        -- Un numero que nadie conecto todavia: no se guarda nada suyo (abajo
        -- se recorta el evento crudo si no produjo nada).
        v_cuentas := array_append(v_cuentas, 'sin_canal');
        CONTINUE;
      END IF;

      FOREACH v_lista IN ARRAY v_listas LOOP
        CONTINUE WHEN jsonb_typeof(v_value->v_lista) IS DISTINCT FROM 'array';

        FOR v_dato IN SELECT d FROM jsonb_array_elements(v_value->v_lista) AS t(d) LOOP
          -- Un evento con datos que la base no admite no puede tirar a los demas: Meta
          -- repetiria el aviso entero, igual, 7 dias. Un fallo de otra clase (la base
          -- caida, sin tiempo) si sube, para que lo reintente.
          BEGIN
            IF v_lista = 'statuses' THEN
              v_que := public.whatsapp_ingerir_estado(v_canal.id, v_canal.negocio_id, v_dato);
            ELSE
              v_que := public.whatsapp_ingerir_mensaje(v_canal.id, v_canal.negocio_id, v_dato,
                                                       v_value->'contacts', v_lista = 'message_echoes');
            END IF;
          EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
            v_que    := 'fallidos';
            v_codigo := SQLSTATE;
          END;
          v_cuentas := array_append(v_cuentas, v_que);
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
  END IF;

  -- El codigo es del ultimo evento que no se pudo guardar. La ruta avisa con el.
  v_resultado := c_ceros || jsonb_strip_nulls(jsonb_build_object('codigo', v_codigo)) || coalesce(
    (SELECT jsonb_object_agg(que, veces)
       FROM (SELECT que, count(*) AS veces FROM unnest(v_cuentas) AS t(que) WHERE que IS NOT NULL GROUP BY que) c), '{}');

  -- Minimizacion: un aviso que no dejo nada en la bandeja (numero sin
  -- conectar, solo ruido) no conserva su contenido ni 7 dias; quedan la
  -- huella (idempotencia), el resumen y los numeros que traia, que es lo que
  -- hace falta para depurar "no me llegan mensajes".
  UPDATE public.eventos_webhook_whatsapp
     SET resultado = v_resultado,
         cuerpo    = CASE WHEN v_cuentas && ARRAY['nuevos', 'ecos', 'editados', 'eliminados', 'estados', 'estados_sin_mensaje', 'fallidos']
                          THEN cuerpo ELSE public.whatsapp_aviso_recortado(v_cuerpo) END
   WHERE id = v_evento_id;

  RETURN v_resultado;
END;
$$;

-- Lo que contesto Meta sobre UNA llave, no sobre el canal: la respuesta tardia de una llave vieja no toca a la nueva.
-- 'reconectar' es que Meta la rechazo, y se tira en ese momento.
CREATE OR REPLACE FUNCTION public.anotar_conexion_de_red(p_llave_id UUID, p_conexion TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_whatsapp UUID;
  v_meta     UUID;
BEGIN
  IF p_conexion IS NULL OR p_conexion NOT IN ('bien', 'reconectar', 'falta_permiso', 'mensajes_apagados') THEN
    RAISE EXCEPTION 'Ese no es un resultado de revisar una llave.' USING ERRCODE = '22023';
  END IF;
  -- El canal antes que la llave, como al terminar y al desconectar.
  SELECT canal_whatsapp_id, canal_meta_id INTO v_whatsapp, v_meta
    FROM redes_privadas.llaves WHERE id = p_llave_id AND estado = 'activa';
  PERFORM 1 FROM public.canales_whatsapp WHERE id = v_whatsapp FOR NO KEY UPDATE;
  PERFORM 1 FROM public.canales_meta     WHERE id = v_meta     FOR NO KEY UPDATE;
  UPDATE redes_privadas.llaves
     SET comprobada_at = now(), updated_at = now(),
         estado        = CASE WHEN p_conexion = 'reconectar' THEN 'retirada' ELSE estado END,
         retirada_por  = CASE WHEN p_conexion = 'reconectar' THEN 'revocada' END,
         llave_cifrada = CASE WHEN p_conexion = 'reconectar' THEN NULL ELSE llave_cifrada END
   WHERE id = p_llave_id AND estado = 'activa';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Si sigue igual no se toca: conexion_at dice desde cuando esta asi, no cuando se reviso.
  UPDATE public.canales_whatsapp SET conexion = p_conexion, conexion_at = now() WHERE id = v_whatsapp AND conexion <> p_conexion;
  UPDATE public.canales_meta     SET conexion = p_conexion, conexion_at = now() WHERE id = v_meta     AND conexion <> p_conexion;
  RETURN true;
END;
$$;

-- Ata el boleto al navegador que lo abre, una sola vez, y dice a que tienda va. En la web solo lo abre el navegador que
-- empezo. NULL si algo no cuadra, y entonces no se gasta.
CREATE OR REPLACE FUNCTION public.abrir_conexion_de_red(p_estado_hash TEXT, p_navegador_hash TEXT, p_inicio_hash TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE redes_privadas.intentos
     SET navegador_hash = p_navegador_hash
   WHERE estado_hash = p_estado_hash AND navegador_hash IS NULL AND p_navegador_hash IS NOT NULL
     AND paso = 'abierto' AND vence_at > now()
     AND (superficie = 'app' OR inicio_hash = p_inicio_hash)
  RETURNING jsonb_build_object('red', red) || redes_privadas.tienda(negocio_id);
$$;

DROP FUNCTION IF EXISTS public.whatsapp_ingerir_cuenta(jsonb, text);
DROP FUNCTION IF EXISTS public.anotar_numero_en_la_nube(uuid, boolean);
ALTER TABLE public.canales_whatsapp
  DROP COLUMN IF EXISTS fuera_de_la_nube_desde,
  DROP COLUMN IF EXISTS fuera_de_la_nube_hasta;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261231000600';

NOTIFY pgrst, 'reload schema';

COMMIT;
