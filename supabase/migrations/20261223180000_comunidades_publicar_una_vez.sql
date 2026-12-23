-- ===========================================================================
-- Comunidades: publicar o comentar una sola vez aunque el envio se repita.
--
-- QUE CAMBIA. publicar_en_comunidad gana un parametro opcional, p_clave. La web
-- manda una clave por envio y la repite al reintentar. Si el primer intento se
-- guardo y solo se perdio la respuesta, el segundo devuelve esa misma publicacion
-- o ese mismo comentario: sin otra fila, sin otro aviso y sin gastar otra cuota.
-- Antes quedaban dos iguales.
--
-- La clave se anota en community_post_quota, el ledger de las cuotas, junto con el
-- id de lo que se publico: dos columnas nuevas, vacias en lo que ya habia. Se borran
-- con el, a las 48 horas o al dar de baja la cuenta. No lo lee ni lo escribe el
-- cliente, asi que no hay permisos que dar.
--
-- Sin p_clave, como llaman las paginas de antes, todo sigue igual. Las puertas
-- (sesion, cuenta, comunidad viva, pertenencia, publicacion visible) van antes de
-- mirar la clave: repetir no contesta nada a quien ya no podria publicar.
--
-- CAMBIA LA FIRMA. Se quita la de cuatro parametros y se crea la de cinco, en la
-- misma transaccion: con las dos vivas PostgREST no sabe a cual llamar y contesta
-- PGRST203 a todas. Mismos permisos que antes.
--
-- ORDEN. Primero esta migracion y despues la web, que ya manda p_clave: al reves,
-- publicar y comentar contestan PGRST202 hasta que se aplique.
--
-- FRENO. Antes de cambiar nada comprueba que la funcion viva es la de
-- 20260916140000 (md5 del cuerpo, sin \r). Si es otra, se detiene sin aplicar nada.
--
-- Reversion: docs/rollback/20261223180000_comunidades_publicar_una_vez_rollback.sql
-- ===========================================================================

SET LOCAL lock_timeout = '5s';

DO $freno$
DECLARE
  v_n int;
  f   record;
BEGIN
  SELECT count(*) INTO v_n
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'publicar_en_comunidad';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'FRENO: public.publicar_en_comunidad tiene % definiciones y debe tener una. No se aplica nada.', v_n;
  END IF;

  SELECT p.prosecdef, md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) AS vivo
    INTO f
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.publicar_en_comunidad(uuid, text, uuid, text[])');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FRENO: public.publicar_en_comunidad tiene otra firma. No se aplica nada: o esta migracion ya esta aplicada, o hay que rehacer el cambio sobre la definicion viva.';
  END IF;
  IF NOT f.prosecdef THEN
    RAISE EXCEPTION 'FRENO: public.publicar_en_comunidad no es SECURITY DEFINER. No se aplica nada: hay que rehacer el cambio sobre la definicion viva.';
  END IF;
  IF f.vivo <> '348cba74edce5c81e294b7ad113a184b' THEN
    RAISE EXCEPTION 'FRENO: el cuerpo vivo de public.publicar_en_comunidad es otro (md5 % y se esperaba 348cba74edce5c81e294b7ad113a184b). No se aplica nada: hay que rehacer el cambio sobre la definicion viva.', f.vivo;
  END IF;
END;
$freno$;

alter table public.community_post_quota
  add column clave   uuid,
  add column post_id uuid;

comment on column public.community_post_quota.clave is
  'La clave que mando la web con ese envio (p_clave de publicar_en_comunidad). Vacia en lo que no es una publicacion o un comentario, y en lo que mando una pagina de antes.';
comment on column public.community_post_quota.post_id is
  'La publicacion o el comentario que dejo ese envio. Sin llave foranea a proposito: si se elimina, el asiento se queda, porque la cuota ya se gasto.';

-- El cuerpo es el de 20260916140000 mas la comprobacion de la clave y su asiento.
drop function public.publicar_en_comunidad(uuid, text, uuid, text[]);
create function public.publicar_en_comunidad(
  p_community_id   uuid,
  p_texto          text,
  p_parent_post_id uuid   default null::uuid,
  p_imagenes       text[] default (array[]::text[]),
  p_clave          uuid   default null::uuid
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_texto  TEXT;
  v_imgs   TEXT[];
  v_n_img  INT;
  v_ruta   TEXT;
  v_madre  RECORD;
  v_previa RECORD;
  v_n      INT;
  v_id     UUID;
  v_creado TIMESTAMPTZ;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM profiles pf WHERE pf.id = v_viewer AND pf.is_hidden) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL THEN
    RAISE EXCEPTION 'Falta la comunidad.' USING ERRCODE = '22023';
  END IF;

  -- COALESCE y no p_imagenes a secas: el cliente puede mandar null explicito
  -- en el jsonb de PostgREST, y entonces array_length daria NULL en vez de 0.
  v_imgs  := COALESCE(p_imagenes, ARRAY[]::TEXT[]);
  v_n_img := COALESCE(array_length(v_imgs, 1), 0);
  -- La comprobacion de dimensiones va DETRAS del conteo y solo si hay algo:
  -- sobre un array vacio array_ndims no devuelve 1 (sale por su guarda de
  -- ndim <= 0), asi que comprobarla antes rechazaria el caso normal -- toda
  -- publicacion sin imagenes -- por un valor que no significa lo que parece.
  IF v_n_img > 0 AND COALESCE(array_ndims(v_imgs), 1) <> 1 THEN
    RAISE EXCEPTION 'No se pudo leer la lista de imagenes.' USING ERRCODE = '22023';
  END IF;
  IF v_n_img > public.comunidades_limite('imagenes_por_publicacion') THEN
    RAISE EXCEPTION 'Puedes adjuntar hasta % imagenes.',
                    public.comunidades_limite('imagenes_por_publicacion')
      USING ERRCODE = '22023';
  END IF;

  -- LA RUTA TIENE QUE SER <comunidad>/<quien publica>/<archivo>. Sin esto, la ruta es un
  -- dato del cliente y una publicacion podria colgar el archivo de otra
  -- persona: quien conoce una ruta ajena la adjunta a su propia publicacion y
  -- la reparte por el muro. Un solo mensaje para todos los fallos de forma, a
  -- proposito: distinguir "ese uuid no es el tuyo" de "esa ruta esta mal"
  -- convertiria el error en un oraculo, y ninguno de los dos casos lo produce
  -- un cliente que funcione.
  FOREACH v_ruta IN ARRAY v_imgs LOOP
    IF v_ruta IS NULL
       OR btrim(v_ruta) = ''
       OR length(v_ruta) > public.comunidades_limite('ruta_imagen_caracteres')
       OR position('..' in v_ruta) > 0
       OR v_ruta NOT LIKE p_community_id::text || '/' || v_viewer::text || '/%'
       OR length(v_ruta) <= length(p_community_id::text) + length(v_viewer::text) + 2 THEN
      RAISE EXCEPTION 'Alguna imagen no se subio bien. Vuelve a intentarlo.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- EL TEXTO ES OBLIGATORIO SALVO QUE HAYA IMAGEN. Las dos ramas van separadas
  -- para que el mensaje diga lo que hay que hacer: "pasaste de 1500" y "no
  -- mandaste nada" son dos arreglos distintos, y el CHECK de la tabla
  -- (community_posts_cuerpo_largo) exige exactamente esto mismo.
  v_texto := btrim(COALESCE(p_texto, ''));
  IF char_length(v_texto) > 1500 THEN
    RAISE EXCEPTION 'El texto no puede pasar de 1500 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_texto) < 1 AND v_n_img = 0 THEN
    RAISE EXCEPTION 'Escribe algo o adjunta una imagen.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM communities c
                  WHERE c.id = p_community_id
                    AND c.is_hidden = FALSE
                    AND c.archived_at IS NULL) THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Leer exige pertenencia y escribir tambien. Un no-miembro que llame a este
  -- RPC con un uuid que vio en "Otras comunidades" se queda aqui.
  IF NOT public.es_miembro_de_comunidad(p_community_id) THEN
    RAISE EXCEPTION 'Unete a la comunidad para publicar.' USING ERRCODE = '42501';
  END IF;

  IF p_parent_post_id IS NOT NULL THEN
    -- COMENTAR EXIGE EXACTAMENTE LO MISMO QUE VER (hallazgo C-1 de la base).
    -- Va PRIMERO y con el MISMO mensaje y codigo que el NOT FOUND de abajo,
    -- para que un bloqueado no pueda distinguir "me bloquearon" de "ya no
    -- existe". Y NO sustituye a las tres de abajo: puedo_ver_publicacion no
    -- mira ni la coherencia de comunidad ni la profundidad.
    IF NOT public.puedo_ver_publicacion(p_parent_post_id) THEN
      RAISE EXCEPTION 'Esa publicacion ya no esta disponible.' USING ERRCODE = 'P0002';
    END IF;

    SELECT p.id, p.community_id, p.parent_post_id, p.is_hidden
      INTO v_madre
      FROM community_posts p WHERE p.id = p_parent_post_id;

    IF NOT FOUND OR v_madre.is_hidden THEN
      RAISE EXCEPTION 'Esa publicacion ya no esta disponible.' USING ERRCODE = 'P0002';
    END IF;
    IF v_madre.community_id <> p_community_id THEN
      RAISE EXCEPTION 'Esa publicacion es de otra comunidad.' USING ERRCODE = '22023';
    END IF;
    -- PROFUNDIDAD 1. Un comentario de nivel 2 no lo leeria ninguna pantalla.
    IF v_madre.parent_post_id IS NOT NULL THEN
      RAISE EXCEPTION 'No se puede responder a un comentario.' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:publicar:' || v_viewer::text, 0));

  -- UN ENVIO, UNA FILA. Con p_clave, si el ledger dice que esta persona ya publico
  -- con esa clave y lo publicado sigue ahi, este envio ya se habia guardado: se
  -- contesta con esa fila, sin otro aviso y sin gastar cuota. Va detras del candado,
  -- para que de dos envios a la vez el segundo encuentre el asiento del primero, y
  -- antes de contar, para que repetir el ultimo del dia no conteste que se acabo la
  -- cuota.
  --
  -- Lo que ya se elimino no cuenta: es un envio nuevo, con otro id, y los reportes
  -- de la eliminada se quedan con ella. eliminada_at es la fecha de las que se
  -- conservan ocultas despues de eliminarlas (20261223140000); leida asi, esta
  -- funcion sirve antes y despues de que exista esa columna.
  IF p_clave IS NOT NULL THEN
    SELECT p.id, p.community_id, p.parent_post_id, p.cuerpo, p.imagenes, p.created_at
      INTO v_previa
      FROM community_post_quota q
      JOIN community_posts p ON p.id = q.post_id AND p.author_id = q.user_id
     WHERE q.user_id = v_viewer
       AND q.clave = p_clave
       AND to_jsonb(p) ->> 'eliminada_at' IS NULL
     ORDER BY q.id DESC
     LIMIT 1;
    IF FOUND THEN
      IF v_previa.community_id <> p_community_id
         OR v_previa.parent_post_id IS DISTINCT FROM p_parent_post_id
         OR v_previa.cuerpo <> v_texto
         OR v_previa.imagenes <> v_imgs THEN
        RAISE EXCEPTION 'Ese envio ya se publico con otro contenido.' USING ERRCODE = '22023';
      END IF;
      RETURN jsonb_build_object('id', v_previa.id, 'created_at', v_previa.created_at);
    END IF;
  END IF;

  -- LA VENTANA SE CUENTA CONTRA EL LEDGER, NO CONTRA EL CONTENIDO (C-3):
  -- community_posts se borra en DURO, asi que contando contenido vivo el ciclo
  -- publicar-borrar-publicar devolvia el contador a cero en cada vuelta. Las
  -- cuotas cuentan sobre TODAS las comunidades del autor, no por comunidad.
  --
  -- Las imagenes NO anaden cuota propia: van dentro de la publicacion, y quien
  -- quiera abusar del almacenamiento choca con las mismas 10 publicaciones y 60
  -- comentarios por 24 horas. El tope de peso por archivo lo pone el bucket.
  SELECT count(*) INTO v_n
    FROM community_post_quota q
   WHERE q.user_id = v_viewer
     AND q.tipo = CASE WHEN p_parent_post_id IS NULL THEN 'publicacion' ELSE 'comentario' END
     AND q.created_at > now() - interval '24 hours';

  IF p_parent_post_id IS NULL
     AND v_n >= public.comunidades_limite('publicaciones_24h') THEN
    RAISE EXCEPTION 'Llegaste al limite de % publicaciones en 24 horas.',
                    public.comunidades_limite('publicaciones_24h')
      USING ERRCODE = '23514';
  END IF;
  IF p_parent_post_id IS NOT NULL
     AND v_n >= public.comunidades_limite('comentarios_24h') THEN
    RAISE EXCEPTION 'Llegaste al limite de % comentarios en 24 horas.',
                    public.comunidades_limite('comentarios_24h')
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO community_posts (community_id, author_id, parent_post_id, cuerpo, imagenes)
  VALUES (p_community_id, v_viewer, p_parent_post_id, v_texto, v_imgs)
  RETURNING id, created_at INTO v_id, v_creado;

  -- El asiento va DESPUES del INSERT y dentro del mismo advisory lock: si el
  -- INSERT falla, la transaccion entera se va y no se gasta cuota; si entra,
  -- el hecho queda escrito aunque la publicacion se borre un segundo despues.
  INSERT INTO community_post_quota (user_id, tipo, clave, post_id)
  VALUES (v_viewer,
          CASE WHEN p_parent_post_id IS NULL THEN 'publicacion' ELSE 'comentario' END, p_clave, v_id);

  RETURN jsonb_build_object('id', v_id, 'created_at', v_creado);
END;
$function$;

comment on function public.publicar_en_comunidad(uuid, text, uuid, text[], uuid) is
  'Unica puerta de escritura del muro: publica o comenta, desde 20260916140000 con hasta 4 imagenes. Concentra pertenencia, profundidad 1, coherencia de comunidad, la guardia de cuenta suspendida, puedo_ver_publicacion sobre la publicacion madre -- comentar exige exactamente lo mismo que ver, incluido el bloqueo BIDIRECCIONAL y la suspension del autor de la madre -- y las dos cuotas por ventana (10 publicaciones y 60 comentarios en 24 h, contra el ledger community_post_quota y no contra community_posts, que se borra en DURO). El texto sigue siendo obligatorio (1..1500) SALVO que venga al menos una imagen, y entonces se admite vacio. Cada ruta tiene que colgar de <auth.uid()>/, sin dos puntos seguidos y con 512 caracteres como maximo, con UN solo mensaje para todos los fallos de forma para no volverlo un oraculo; la misma regla la vuelve a exigir el CHECK community_posts_imagenes_validas. Desde 20261223180000 acepta p_clave, la clave de un envio, y la anota en el ledger con lo que publico: repetirlo con la misma clave devuelve esa fila mientras siga ahi, sin otro aviso y sin gastar cuota; con otro contenido, 22023. Una sola firma viva, siempre: con dos, PostgREST responde 300 PGRST203 a TODAS las llamadas.';

revoke all on function public.publicar_en_comunidad(uuid, text, uuid, text[], uuid) from public, anon, authenticated;
grant execute on function public.publicar_en_comunidad(uuid, text, uuid, text[], uuid) to authenticated;

-- ===========================================================================
-- Comprobaciones: una sola definicion, la de cinco parametros con los tres
-- ultimos opcionales, SECURITY DEFINER, su search_path y solo para authenticated;
-- y las dos columnas del ledger, opcionales.
-- ===========================================================================
DO $verify$
DECLARE
  v_n int;
  f   record;
BEGIN
  SELECT count(*) INTO v_n
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'publicar_en_comunidad';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'VERIFY: public.publicar_en_comunidad tiene % definiciones y debe tener una', v_n;
  END IF;

  SELECT p.oid, p.prosecdef, p.proconfig, p.pronargdefaults
    INTO f
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.publicar_en_comunidad(uuid, text, uuid, text[], uuid)');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VERIFY: public.publicar_en_comunidad no tiene los cinco parametros';
  END IF;
  IF f.pronargdefaults <> 3 THEN
    RAISE EXCEPTION 'VERIFY: public.publicar_en_comunidad tiene % parametros opcionales y deben ser tres', f.pronargdefaults;
  END IF;
  IF NOT f.prosecdef THEN
    RAISE EXCEPTION 'VERIFY: public.publicar_en_comunidad no es SECURITY DEFINER';
  END IF;
  IF NOT COALESCE(f.proconfig @> ARRAY['search_path=public'], false) THEN
    RAISE EXCEPTION 'VERIFY: public.publicar_en_comunidad no tiene search_path=public';
  END IF;
  IF has_function_privilege('public', f.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY: PUBLIC ejecuta public.publicar_en_comunidad';
  END IF;
  IF has_function_privilege('anon', f.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY: anon ejecuta public.publicar_en_comunidad';
  END IF;
  IF NOT has_function_privilege('authenticated', f.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY: authenticated no ejecuta public.publicar_en_comunidad';
  END IF;

  SELECT count(*) INTO v_n
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.community_post_quota'::regclass
     AND a.attname IN ('clave', 'post_id')
     AND a.atttypid = 'uuid'::regtype
     AND NOT a.attnotnull AND NOT a.attisdropped;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'VERIFY: a public.community_post_quota le faltan clave y post_id, uuid y opcionales';
  END IF;
END;
$verify$;

notify pgrst, 'reload schema';
