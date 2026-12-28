-- ===========================================================================
-- Reversion de 20261223180000_comunidades_publicar_una_vez.sql
--
-- publicar_en_comunidad vuelve a la definicion que tenia antes, la de cuatro
-- parametros, copiada sin cambios (cuerpo, comentario y permisos) de
-- 20260916140000, y el ledger de las cuotas pierde sus dos columnas. No toca
-- filas: lo que se publico con clave se queda igual, y la cuota gastada tambien.
--
-- ANTES, LA WEB. La web nueva manda p_clave: si sigue publicada, publicar y
-- comentar contestan PGRST202. Primero se revierte la web y despues esto.
--
-- No revisa el cuerpo vivo antes de reemplazarlo. Se aplica a mano y entera: el
-- BEGIN y el COMMIT de abajo la hacen una sola transaccion. Se puede correr dos
-- veces.
--
-- DESPUES. La fila de la migracion se queda en el historial
-- (supabase_migrations.schema_migrations, version '20261223180000'). Para volver a
-- aplicarla con scripts/apply-migration.mjs hay que quitar antes esa fila: la
-- herramienta se niega a reaplicar una version.
-- ===========================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';

drop function if exists public.publicar_en_comunidad(uuid, text, uuid, text[], uuid);
create or replace function public.publicar_en_comunidad(
  p_community_id   uuid,
  p_texto          text,
  p_parent_post_id uuid   default null::uuid,
  p_imagenes       text[] default (array[]::text[])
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
  INSERT INTO community_post_quota (user_id, tipo)
  VALUES (v_viewer,
          CASE WHEN p_parent_post_id IS NULL THEN 'publicacion' ELSE 'comentario' END);

  RETURN jsonb_build_object('id', v_id, 'created_at', v_creado);
END;
$function$;

comment on function public.publicar_en_comunidad(uuid, text, uuid, text[]) is
  'Unica puerta de escritura del muro: publica o comenta, desde 20260916140000 con hasta 4 imagenes. Concentra pertenencia, profundidad 1, coherencia de comunidad, la guardia de cuenta suspendida, puedo_ver_publicacion sobre la publicacion madre -- comentar exige exactamente lo mismo que ver, incluido el bloqueo BIDIRECCIONAL y la suspension del autor de la madre -- y las dos cuotas por ventana (10 publicaciones y 60 comentarios en 24 h, contra el ledger community_post_quota y no contra community_posts, que se borra en DURO). El texto sigue siendo obligatorio (1..1500) SALVO que venga al menos una imagen, y entonces se admite vacio. Cada ruta tiene que colgar de <auth.uid()>/, sin dos puntos seguidos y con 512 caracteres como maximo, con UN solo mensaje para todos los fallos de forma para no volverlo un oraculo; la misma regla la vuelve a exigir el CHECK community_posts_imagenes_validas. Gano el cuarto parametro con DROP + CREATE: un CREATE OR REPLACE habria dejado dos firmas vivas y PostgREST responde 300 PGRST203 a TODAS las llamadas cuando hay sobrecarga.';

revoke all on function public.publicar_en_comunidad(uuid, text, uuid, text[]) from public, anon, authenticated;
grant execute on function public.publicar_en_comunidad(uuid, text, uuid, text[]) to authenticated;

alter table public.community_post_quota
  drop column if exists clave,
  drop column if exists post_id;

-- ---------------------------------------------------------------------------
-- Comprobacion: una sola definicion, la de antes. Si no, se detiene y no cambia
-- nada.
-- ---------------------------------------------------------------------------
DO $verify_rollback$
DECLARE
  v_n    int;
  v_vivo text;
BEGIN
  SELECT count(*) INTO v_n
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'publicar_en_comunidad';
  SELECT md5(replace(p.prosrc, chr(13) || chr(10), chr(10))) INTO v_vivo
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.publicar_en_comunidad(uuid, text, uuid, text[])');
  IF v_n <> 1 OR v_vivo IS DISTINCT FROM '348cba74edce5c81e294b7ad113a184b' THEN
    RAISE EXCEPTION 'VERIFY ROLLBACK: public.publicar_en_comunidad no es la de antes (% definiciones, md5 %)',
      v_n, COALESCE(v_vivo, 'ninguno');
  END IF;
END;
$verify_rollback$;

notify pgrst, 'reload schema';

COMMIT;
