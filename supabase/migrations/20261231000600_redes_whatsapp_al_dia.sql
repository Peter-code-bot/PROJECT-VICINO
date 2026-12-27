-- "Mis redes": lo que la base sabe de un WhatsApp, al dia.
--
--   ingerir_webhook_whatsapp   lo que llega a un numero que su tienda desconecto cuenta como 'sin_canal', igual que lo de uno
--                              que nadie conecto. En Instagram y Messenger ya era asi (20261228001000). Lo que alguien retira
--                              en WhatsApp se retira tambien aqui, si estaba guardado. Y ahora lee account_update.
--   whatsapp_ingerir_cuenta    nueva. PARTNER_REMOVED es que la tienda quito la conexion desde su telefono: los numeros que
--                              conecto en esa cuenta quedan en 'reconectar' y su llave se tira. Manda la hora del aviso:
--                              repetido, o tarde, no toca lo que se conecto despues.
--   fuera_de_la_nube_desde     dos columnas nuevas de canales_whatsapp: la primera y la ultima vez que Meta dijo que ese numero
--   fuera_de_la_nube_hasta     ya no esta en su nube. Las pone y las quita la revision de cada dia (anotar_numero_en_la_nube,
--                              nueva); tambien las quita anotar_conexion_de_red al anotar 'bien'.
--   abrir_conexion_de_red      contesta ademas cuantos segundos le quedan a ese viaje.
--
-- Las tres que cambian conservan su firma y sus permisos. No cambia ninguna fila.
--
-- ORDEN CON LA WEB: ninguno. La de antes no mira nada de esto, y la nueva sin esto se porta como la de antes. Meta solo manda
-- account_update si se le pide en su panel (la app > WhatsApp > Configuracion); mientras, lo demas funciona igual.
--
-- FRENO. Las tres que cambian tienen que ser las que se revisaron (de 20261227000800 y 20261228000000), o ya las de aqui.
-- Con esta puesta, esas dos ya no se pueden repetir: se detienen solas y no cambian nada. La segunda ya se detenia desde
-- 20261229000300, y dice que "alguna tabla quedo sin RLS" aunque todas la tienen: es que hay mas tablas de las que espera.
-- Para regresar, primero la reversion de esta.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261231000600_redes_whatsapp_al_dia_rollback.sql. Va antes que las de esas dos.
-- Prueba: scripts/test-redes-whatsapp-al-dia-sql.ts.

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v     RECORD;
  v_md5 TEXT;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('public.ingerir_webhook_whatsapp(text,text)',    'a04cd3a10af6ae84425d0b1d1ce52543', '58f80accb3c8714025471ead2a1ad0dd'),
      ('public.anotar_conexion_de_red(uuid,text)',      '0fe3fa46d6fab96c5c02b7e343e46ac2', '042e2568b6676cf8bac9ded7a173f94d'),
      ('public.abrir_conexion_de_red(text,text,text)',  '9db298199e1480cee98889043978f900', 'aa51f9a16a2d5cba09c10c8b86e13e7a'),
      -- Las nuevas: no estan, o son estas.
      ('public.whatsapp_ingerir_cuenta(jsonb,text)',    NULL, '05617c108ce56dc4f59ff6b3598043b6'),
      ('public.anotar_numero_en_la_nube(uuid,boolean)', NULL, 'eb7fe144b4a18cd5bf9295c76f719e01')
    ) t(funcion, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.funcion));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'redes: el cuerpo vivo de % no es el revisado (md5 %). No se aplica nada.', v.funcion, coalesce(v_md5, 'no esta');
    END IF;
  END LOOP;
END
$freno$;

ALTER TABLE public.canales_whatsapp
  ADD COLUMN IF NOT EXISTS fuera_de_la_nube_desde TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fuera_de_la_nube_hasta TIMESTAMPTZ;

COMMENT ON COLUMN public.canales_whatsapp.fuera_de_la_nube_desde IS
  'Desde cuando dice Meta que ese numero ya no esta en su nube. Vacia: sigue ahi, o lo conecto el equipo y aqui no se revisa.';
COMMENT ON COLUMN public.canales_whatsapp.fuera_de_la_nube_hasta IS
  'La ultima vez que Meta lo dijo. Si es la misma que la primera, puede ser un cambio de telefono y que ya haya vuelto.';

-- ---------------------------------------------------------------------------
-- 1. Los avisos de WhatsApp.
-- ---------------------------------------------------------------------------

-- Un aviso account_update: algo le paso a una cuenta entera, con todos sus numeros. Devuelve en que cuenta del resumen va.
-- De que cuenta habla lo dice waba_info: en un PARTNER_REMOVED, entry[].id es el negocio que recibe el aviso.
-- Un numero que conecto el equipo no se toca: no tiene llave aqui, y nadie lo regresaria de 'reconectar'.
CREATE OR REPLACE FUNCTION public.whatsapp_ingerir_cuenta(p_valor JSONB, p_hora TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_cuenta  TEXT := p_valor->'waba_info'->>'waba_id';
  v_momento TIMESTAMPTZ;
  v_canal   UUID;
  v_que     TEXT := 'sin_canal';
BEGIN
  -- Quien registro su numero en otro telefono no lo desconecto, y puede volver solo: lo sigue la revision de cada dia.
  IF p_valor->>'event' IS DISTINCT FROM 'PARTNER_REMOVED'
     OR p_valor->'disconnection_info'->>'reason' IS NOT DISTINCT FROM 'USER_RE_REGISTERED'
     OR v_cuenta IS NULL OR v_cuenta !~ '^[0-9]{5,32}$' THEN
    RETURN 'ignorados';
  END IF;

  -- En segundos, o en milisegundos como en Instagram y Messenger. Sin hora no se sabe si ya lo conecto otra vez.
  v_momento := CASE WHEN p_hora ~ '^[0-9]{10}$' THEN to_timestamp(p_hora::bigint)
                    WHEN p_hora ~ '^[0-9]{13}$' THEN to_timestamp(p_hora::bigint / 1000.0) END;
  IF v_momento IS NULL THEN
    RETURN 'ignorados';
  END IF;

  -- El canal antes que la llave, como al terminar y al desconectar; si son varios, siempre en el mismo orden.
  FOR v_canal IN SELECT id FROM public.canales_whatsapp
                  WHERE waba_id = v_cuenta AND origen = 'vendedor' AND conexion <> 'desconectada'
                  ORDER BY id FOR NO KEY UPDATE LOOP
    UPDATE redes_privadas.llaves
       SET estado = 'retirada', retirada_por = 'revocada', llave_cifrada = NULL, updated_at = now()
     WHERE canal_whatsapp_id = v_canal AND estado = 'activa' AND created_at <= v_momento;
    IF FOUND THEN
      UPDATE public.canales_whatsapp SET conexion = 'reconectar', conexion_at = now() WHERE id = v_canal;
      v_que := 'desconectados';
    ELSIF v_que = 'sin_canal' THEN
      -- Ya estaba asi, o se conecto despues de ese aviso.
      v_que := 'ignorados';
    END IF;
  END LOOP;
  RETURN v_que;
END;
$$;

-- La firma, el cuerpo y la huella son iguales a 20261227000800.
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

      -- Lo que le paso a una cuenta entera: no dice de que numero.
      IF v_change->>'field' = 'account_update' THEN
        v_cuentas := array_append(v_cuentas, public.whatsapp_ingerir_cuenta(v_value, v_entry->>'time'));
        CONTINUE;
      END IF;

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
      SELECT id, negocio_id, conexion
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
          -- Un numero que su tienda solto cuenta como uno que nadie conecto. Pero lo que alguien
          -- retira se retira tambien aqui.
          IF v_canal.conexion = 'desconectada'
             AND NOT EXISTS (SELECT 1 FROM public.mensajes_whatsapp
                              WHERE wamid = v_dato->'revoke'->>'original_message_id' AND v_dato->>'type' = 'revoke'
                                AND negocio_id = v_canal.negocio_id) THEN
            v_cuentas := array_append(v_cuentas, 'sin_canal');
            CONTINUE;
          END IF;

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
  -- hace falta para depurar "no me llegan mensajes". Tampoco si trae algo de un
  -- numero que su tienda solto. (Con = ANY no se sabria: lo repetido deja un NULL en
  -- v_cuentas.)
  UPDATE public.eventos_webhook_whatsapp
     SET resultado = v_resultado,
         cuerpo    = CASE WHEN v_cuentas && ARRAY['nuevos', 'ecos', 'editados', 'eliminados', 'estados', 'estados_sin_mensaje', 'fallidos']
                           AND array_position(v_cuentas, 'sin_canal') IS NULL
                          THEN cuerpo ELSE public.whatsapp_aviso_recortado(v_cuerpo) END
   WHERE id = v_evento_id;

  RETURN v_resultado;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. La revision de cada dia.
-- ---------------------------------------------------------------------------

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
  -- 'bien' en un WhatsApp es tambien que su numero sigue en la nube: es lo primero que se le pregunta a Meta.
  UPDATE public.canales_whatsapp SET fuera_de_la_nube_desde = NULL, fuera_de_la_nube_hasta = NULL
   WHERE id = v_whatsapp AND p_conexion = 'bien' AND fuera_de_la_nube_desde IS NOT NULL;
  RETURN true;
END;
$$;

-- Si Meta dice que el numero de esa llave sigue en su nube. La marca se pone al salir y se quita al volver: mientras siga
-- fuera, dice desde cuando y cual fue la ultima vez que Meta lo dijo. No cambia `conexion`: al cambiar de telefono Meta lo
-- saca, y puede volver solo.
CREATE OR REPLACE FUNCTION public.anotar_numero_en_la_nube(p_llave_id UUID, p_sigue BOOLEAN)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_canal UUID;
BEGIN
  IF p_sigue IS NULL THEN
    RAISE EXCEPTION 'Falta decir si ese numero sigue en la nube.' USING ERRCODE = '22023';
  END IF;
  SELECT canal_whatsapp_id INTO v_canal FROM redes_privadas.llaves WHERE id = p_llave_id AND estado = 'activa';
  PERFORM 1 FROM public.canales_whatsapp WHERE id = v_canal FOR NO KEY UPDATE;
  -- Con el canal tomado su llave ya no cambia: la respuesta tardia de una vieja no marca a la nueva.
  UPDATE public.canales_whatsapp
     SET fuera_de_la_nube_desde = CASE WHEN p_sigue THEN NULL ELSE coalesce(fuera_de_la_nube_desde, now()) END,
         fuera_de_la_nube_hasta = CASE WHEN p_sigue THEN NULL ELSE now() END
   WHERE id = v_canal AND EXISTS (SELECT 1 FROM redes_privadas.llaves WHERE id = p_llave_id AND estado = 'activa');
  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. El plazo de un viaje.
-- ---------------------------------------------------------------------------

-- Ata el boleto al navegador que lo abre, una sola vez, y dice a que tienda va. En la web solo lo abre el navegador que
-- empezo. NULL si algo no cuadra, y entonces no se gasta.
-- `segundos`: lo que le queda, para no empezar en Meta un tramite que ya no llega.
CREATE OR REPLACE FUNCTION public.abrir_conexion_de_red(p_estado_hash TEXT, p_navegador_hash TEXT, p_inicio_hash TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE redes_privadas.intentos
     SET navegador_hash = p_navegador_hash
   WHERE estado_hash = p_estado_hash AND navegador_hash IS NULL AND p_navegador_hash IS NOT NULL
     AND paso = 'abierto' AND vence_at > now()
     AND (superficie = 'app' OR inicio_hash = p_inicio_hash)
  RETURNING jsonb_build_object('red', red, 'segundos', floor(extract(epoch FROM vence_at - now()))::integer)
            || redes_privadas.tienda(negocio_id);
$$;

-- ---------------------------------------------------------------------------
-- 4. Quien ejecuta que, y lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.whatsapp_ingerir_cuenta(JSONB, TEXT)       FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.anotar_numero_en_la_nube(UUID, BOOLEAN)    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.anotar_numero_en_la_nube(UUID, BOOLEAN) TO service_role;

DO $verify$
DECLARE
  v     RECORD;
  v_rol TEXT;
BEGIN
  IF (SELECT count(*) FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.table_name = 'canales_whatsapp'
         AND c.column_name IN ('fuera_de_la_nube_desde', 'fuera_de_la_nube_hasta')
         AND concat_ws(' ', c.data_type, c.is_nullable, c.column_default) = 'timestamp with time zone YES') <> 2 THEN
    RAISE EXCEPTION 'canales_whatsapp: fuera_de_la_nube_desde o fuera_de_la_nube_hasta no quedo como se esperaba';
  END IF;

  -- `rol` es el unico de fuera que la llama; vacio, ninguno.
  FOR v IN SELECT * FROM (VALUES
      ('public.ingerir_webhook_whatsapp(text,text)',    '58f80accb3c8714025471ead2a1ad0dd', true,  'anon'),
      ('public.whatsapp_ingerir_cuenta(jsonb,text)',    '05617c108ce56dc4f59ff6b3598043b6', false, NULL),
      ('public.anotar_conexion_de_red(uuid,text)',      '042e2568b6676cf8bac9ded7a173f94d', true,  'service_role'),
      ('public.anotar_numero_en_la_nube(uuid,boolean)', 'eb7fe144b4a18cd5bf9295c76f719e01', true,  'service_role'),
      ('public.abrir_conexion_de_red(text,text,text)',  'aa51f9a16a2d5cba09c10c8b86e13e7a', true,  'service_role')
    ) t(funcion, cuerpo, definer, rol)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.funcion) AND p.prosecdef = v.definer
                      AND md5(replace(p.prosrc, chr(13), '')) = v.cuerpo AND p.proconfig @> ARRAY['search_path=""']
                      -- El mismo dueno que la tabla: corre con sus permisos.
                      AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.canales_whatsapp'::regclass)) THEN
      RAISE EXCEPTION '%: no quedo como se esperaba', v.funcion;
    END IF;
    FOREACH v_rol IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      -- El webhook llega sin sesion y quien decide es la firma de Meta: aqui solo importa que siga abierto.
      CONTINUE WHEN v.rol = 'anon' AND v_rol <> 'anon';
      IF has_function_privilege(v_rol, v.funcion, 'EXECUTE') <> (v_rol IS NOT DISTINCT FROM v.rol) THEN
        RAISE EXCEPTION '%: permisos inesperados para %', v.funcion, v_rol;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = 'public.ingerir_webhook_whatsapp(text,text)'::regprocedure AND p.proconfig @> ARRAY['statement_timeout=8s']) THEN
    RAISE EXCEPTION 'el webhook perdio su tope de tiempo';
  END IF;
  -- A lo privado no se llega desde una funcion que se pueda llamar sin sesion.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.prosrc LIKE '%redes_privadas%' AND has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'redes_privadas: se llega sin sesion por alguna funcion';
  END IF;
END
$verify$;

NOTIFY pgrst, 'reload schema';
