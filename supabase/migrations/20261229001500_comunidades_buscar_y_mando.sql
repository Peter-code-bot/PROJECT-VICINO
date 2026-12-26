-- Comunidades: buscarlas por su nombre y pasárselas a otra persona.
--
--   buscar_comunidades(texto, lat, lng, tope)
--       Por cualquier parte del nombre, sin acentos ni mayúsculas, y con las letras de adorno como las del teclado. Las
--       públicas salen de donde sea. Una privada, solo si está cerca de la ubicación dada, como en
--       descubrir_comunidades, si ya soy parte o si pedí entrar: por su nombre no se puede sacar de lejos.
--   pasar_mando_comunidad(comunidad, persona)
--       Quien la administra se la deja a un miembro, y se queda como moderador o, si ya no caben, como miembro.
--   comunidad_traspasa_mando
--       Cuando quien la administra se va, la hereda el moderador con más tiempo en la comunidad; si nadie modera, el
--       miembro con más tiempo. Las cuentas suspendidas van al final: no podrían administrarla. Y ahora se le avisa.
--   nombrar_moderador_comunidad
--       Igual que antes, pero quién administra se mira con la llave ya tomada, por si la pasó mientras tanto.
--   editar_visibilidad_comunidad
--       Al hacerla pública, avisa que ya pueden entrar a quienes esperaban respuesta.
--
-- Que haya una sola persona al mando lo cuida la llave comunidad:mando, no un índice. Quien la pasa la toma después de las
-- de la persona que la recibe: el orden de siempre, primero la persona y luego la comunidad.
--
-- La búsqueda lee todas las comunidades vivas cada vez: con miles convendrá un índice.
--
-- Qué NO cambia: tablas, filas, ni quién podía llamar a lo que ya existía.
--
-- ORDEN CON LA WEB: primero esta migración y después la web. Si la web sale antes, no enseña el botón de pasarla, y la caja
-- de búsqueda se quita sola a la primera; solo se adelantan unos textos: la ayuda, que ya dice quién la hereda y cómo
-- pasarla, y el de «pública», que ya dice que se encuentra por su nombre.
-- Se puede repetir. Sin BEGIN/COMMIT: la transacción la pone quien la aplica.
-- Reversión: docs/rollback/20261229001500_comunidades_buscar_y_mando_rollback.sql
-- Prueba: scripts/test-comunidades-buscar-y-mando-sql.ts

SET LOCAL lock_timeout = '5s';

-- FRENO. Las que cambian son las conocidas, vigentes o de este archivo, y las nuevas no están o son estas mismas.
DO $freno$
DECLARE
  v record;
  v_md5 text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.buscar_comunidades(text,double precision,double precision,integer)', NULL, '399136a2796642a61693a251fc131724'),
      ('public.pasar_mando_comunidad(uuid,uuid)', NULL, '08a6747acdd62bd0daf33e6a1933a3c9'),
      ('public.comunidad_traspasa_mando(uuid,uuid)', '264ab7990a2eac1f48c77ac9b895f09c', 'c9ab41053b3fefd35892a701be037cf5'),
      ('public.nombrar_moderador_comunidad(uuid,uuid)', 'c7570fcc35ef05f21fa8ae64f84a333f', 'f408c6a38cbab83d4c9c8e4abe4fec20'),
      ('public.editar_visibilidad_comunidad(uuid,boolean)', '05c7d18dd800aa9ad56c08661389cb57', '9b778d29390911d0939fae9d892556a0')
    ) AS t (firma, vigente, nueva)
  LOOP
    v_md5 := (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(v.firma));
    IF v_md5 IS DISTINCT FROM v.vigente AND v_md5 IS DISTINCT FROM v.nueva THEN
      RAISE EXCEPTION 'FRENO: % no es la conocida (md5 %). No se aplica nada.', v.firma, coalesce(v_md5, 'no existe');
    END IF;
  END LOOP;
END
$freno$;

CREATE OR REPLACE FUNCTION public.buscar_comunidades(
  p_texto text,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL,
  result_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid, nombre text, descripcion text,
  miembros_count integer, publicaciones_count integer,
  ultima_publicacion_at timestamp with time zone,
  distancia_m integer,
  es_privada boolean, soy_miembro boolean, mi_rol text, solicitud_pendiente boolean,
  puedo_entrar boolean,
  categoria_id text, foto_path text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  -- Los acentos, la tecla alrededor de un número y lo que da color a un signo. NFKD los separa de su letra, y de paso
  -- vuelve normales las de adorno. Como en comunidad_normaliza, la ñ cuenta como n.
  c_encima  CONSTANT text := '[\u0300-\u036f\u20e3\ufe0e\ufe0f]';
  c_radio   CONSTANT integer := public.comunidades_limite('radio_descubrir_metros');
  v_viewer  uuid := (SELECT auth.uid());
  v_texto   text;
  v_punto   public.geography;
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;

  v_texto := regexp_replace(normalize(COALESCE(p_texto, ''), NFKD), c_encima, '', 'g');
  v_texto := lower(btrim(regexp_replace(v_texto, '\s+', ' ', 'g')));
  IF char_length(v_texto) NOT BETWEEN 3 AND 60 THEN
    RAISE EXCEPTION 'Escribe de 3 a 60 letras.' USING ERRCODE = '22023';
  END IF;

  -- Si falta una de las dos no hay ubicación: se busca igual, sin distancias. NaN también cae fuera del rango.
  IF p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    IF p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
      RAISE EXCEPTION 'Ubicacion invalida.' USING ERRCODE = '22023';
    END IF;
    v_punto := public.ST_MakePoint(round(p_lng::numeric, 3)::double precision,
                                   round(p_lat::numeric, 3)::double precision)::public.geography;
  END IF;

  RETURN QUERY
  SELECT c.id, c.nombre, c.descripcion,
         c.miembros_count, c.publicaciones_count, c.ultima_publicacion_at,
         d.metros,
         c.es_privada,
         (yo.role IS NOT NULL),
         yo.role,
         p.pendiente,
         (NOT c.es_privada
          OR yo.role IS NOT NULL
          OR c.owner_id IS NOT DISTINCT FROM v_viewer
          OR public.solicitud_aceptada_vigente(c.id, v_viewer)),
         c.categoria_id,
         CASE WHEN NOT c.es_privada OR yo.role IS NOT NULL THEN c.foto_path END
    FROM public.communities c
    LEFT JOIN public.community_members yo
           ON yo.community_id = c.id AND yo.user_id = v_viewer AND yo.left_at IS NULL
    CROSS JOIN LATERAL (
      -- Por su lugar en el nombre y no con LIKE: %, _ y \ son letras como las demás.
      SELECT strpos(lower(regexp_replace(regexp_replace(normalize(c.nombre, NFKD), c_encima, '', 'g'), '\s+', ' ', 'g')),
                    v_texto) AS lugar
    ) n
    CROSS JOIN LATERAL (
      SELECT COALESCE(public.ST_DWithin(c.centro, v_punto, c_radio), FALSE) AS cerca,
             EXISTS (SELECT 1 FROM public.community_join_requests r
                      WHERE r.community_id = c.id AND r.user_id = v_viewer
                        AND r.status = 'pendiente') AS pendiente
    ) p
    CROSS JOIN LATERAL (
      -- En cubos de 500 m, como en descubrir_comunidades. De una privada lejana, que sale por ser mía, no se dice.
      SELECT CASE WHEN p.cerca OR NOT c.es_privada
                  THEN (CEIL(public.ST_Distance(c.centro, v_punto) / 500) * 500)::integer END AS metros
    ) d
   WHERE c.is_hidden = FALSE
     AND c.archived_at IS NULL
     AND c.miembros_count > 0
     AND n.lugar > 0
     AND (NOT c.es_privada OR p.cerca OR p.pendiente OR yo.role IS NOT NULL)
     -- Con un bloqueo de por medio no sale, salvo que ya esté dentro: esa la sigo viendo en «Mis comunidades».
     AND (yo.role IS NOT NULL OR c.owner_id IS NULL OR NOT public.hay_bloqueo_con(c.owner_id))
   ORDER BY (n.lugar = 1) DESC, d.metros, c.miembros_count DESC, c.id
   LIMIT LEAST(GREATEST(COALESCE(result_limit, 20), 1), 20);
END;
$function$;

COMMENT ON FUNCTION public.buscar_comunidades(text, double precision, double precision, integer) IS
  'Busca comunidades por cualquier parte de su nombre (de 3 a 60 letras; sin acentos, mayúsculas ni espacios de más; las de adorno valen como las del teclado; %, _ y \ son letras). Con las columnas de descubrir_comunidades y sus exclusiones (ocultas, archivadas, sin miembros, bloqueo con quien la administra), pero también salen las de quien pregunta, con soy_miembro y mi_rol. Las públicas salen de donde sea; una privada, solo dentro del radio de descubrir, si ya es suya o si pidió entrar. Primero las que empiezan igual; luego por cercanía o, sin ubicación, por miembros. Hasta 20. Solo con sesión (42501).';

CREATE OR REPLACE FUNCTION public.pasar_mando_comunidad(p_community_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_viewer      uuid := (SELECT auth.uid());
  v_nombre      text;
  v_suspendida  boolean;
  v_moderadores integer;
  v_mi_rol      text;
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = v_viewer THEN
    RAISE EXCEPTION 'Elige a otra persona.' USING ERRCODE = '22023';
  END IF;

  -- Las dos llaves de quien la recibe, en el orden de fundar_comunidad_v2, y al final la de la comunidad. Con la primera,
  -- dos comunidades pasadas a la vez a la misma persona no rebasan su tope; con la segunda, no sale, ni la sacan, ni borra
  -- su cuenta a la mitad. Todo lo que sigue se lee ya con las tres.
  PERFORM pg_advisory_xact_lock(hashtextextended('comunidad:fundar:' || p_user_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('comunidad:membresia:' || p_user_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  IF NOT EXISTS (SELECT 1 FROM public.community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede pasarla.' USING ERRCODE = '42501';
  END IF;

  SELECT c.nombre INTO v_nombre
    FROM public.communities c
   WHERE c.id = p_community_id AND c.archived_at IS NULL AND c.is_hidden = FALSE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  -- Su perfil y luego su fila, el orden en que los toma un borrado de cuenta que no pasa por delete_user_data.
  SELECT pf.is_hidden INTO v_suspendida FROM public.profiles pf WHERE pf.id = p_user_id FOR KEY SHARE;
  PERFORM 1
     FROM public.community_members m
    WHERE m.community_id = p_community_id AND m.user_id = p_user_id AND m.left_at IS NULL
      FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;

  -- Los tres motivos con el mismo texto y el mismo código: no se dice si está suspendida, si hay un bloqueo o si ya llegó
  -- a su tope. El tope es el de fundar, contado sobre las que administra: así se le puede regresar una que pasó.
  IF v_suspendida
     OR public.hay_bloqueo_con(p_user_id)
     OR (SELECT count(*) FROM public.communities c WHERE c.owner_id = p_user_id AND c.archived_at IS NULL)
        >= public.comunidades_limite('comunidades_fundadas_vivas') THEN
    RAISE EXCEPTION 'Esa persona no puede administrar otra comunidad por ahora.' USING ERRCODE = '23514';
  END IF;

  -- Sin contar a quien la recibe: si moderaba, deja su lugar.
  SELECT count(*) INTO v_moderadores
    FROM public.community_members m
   WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator' AND m.user_id <> p_user_id;
  v_mi_rol := CASE WHEN v_moderadores < public.comunidades_limite('moderadores_por_comunidad')
                   THEN 'moderator' ELSE 'member' END;

  -- Los dos roles en una sola sentencia: en ningún momento hay cero ni dos al mando.
  UPDATE public.community_members m
     SET role = CASE WHEN m.user_id = p_user_id THEN 'owner' ELSE v_mi_rol END
   WHERE m.community_id = p_community_id AND m.user_id IN (v_viewer, p_user_id) AND m.left_at IS NULL;
  UPDATE public.communities SET owner_id = p_user_id WHERE id = p_community_id;

  PERFORM public.comunidad_notifica(
    p_user_id, 'comunidad_moderador', 'Ahora administras una comunidad',
    'Te pasaron la comunidad ' || v_nombre || '. Ahora la administras tú.',
    jsonb_build_object('community_id', p_community_id));

  RETURN jsonb_build_object('community_id', p_community_id, 'user_id', p_user_id, 'mi_rol', v_mi_rol);
END;
$function$;

COMMENT ON FUNCTION public.pasar_mando_comunidad(uuid, uuid) IS
  'Quien administra una comunidad se la deja a un miembro vivo. Solo con la cuenta activa y la comunidad a la vista (P0002). Se queda como moderador si hay lugar y, si no, como miembro: lo dice mi_rol. La otra persona no puede estar suspendida, tener un bloqueo con quien la pasa ni administrar ya las que permite comunidades_fundadas_vivas: los tres casos contestan lo mismo (23514). Llaves: comunidad:fundar y comunidad:membresia de quien la recibe, y luego comunidad:mando. Le avisa.';

-- Cuerpo de 20260912200000, con otro orden para elegir y el aviso.
CREATE OR REPLACE FUNCTION public.comunidad_traspasa_mando(
  p_community_id uuid,
  p_saliente     uuid
)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_relevo uuid;
  v_nombre text;
BEGIN
  -- LA LLAVE DE MANDO, AQUI Y NO EN CADA LLAMANTE. El mando es un invariante
  -- POR COMUNIDAD, no por usuario: dos salidas simultaneas de la misma
  -- comunidad tienen que serializarse aunque sean de dos personas distintas.
  -- Tomarla dentro es lo que garantiza que ningun camino se la olvide.
  --
  -- No introduce ciclo: esta funcion no pide ninguna llave de usuario, asi que
  -- el orden global usuario -> comunidad se sigue respetando. Y si el llamante
  -- ya la tiene (alternar_membresia_comunidad), volver a pedirla es un no-op:
  -- los advisory locks son reentrantes dentro de la misma transaccion.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  -- El relevo ya se hizo: delete_user_data la llama y, al borrar la fila de
  -- quien se va, el trigger la llama otra vez. Sin esto, la segunda pondria al
  -- mando tambien a otra persona, porque la que ya lo tiene dejo de moderar.
  IF EXISTS (SELECT 1 FROM community_members m
              WHERE m.community_id = p_community_id AND m.user_id <> p_saliente
                AND m.left_at IS NULL AND m.role = 'owner') THEN
    RETURN;
  END IF;

  -- Mismo criterio determinista en los tres caminos: primero quien modera,
  -- luego el resto, y en cada grupo el mas antiguo por (joined_at, user_id).
  -- Las cuentas suspendidas, al final: no podrian administrarla.
  --
  -- FOR UPDATE es la coraza entera, y sustituye a las dos que habia. Bloquea la
  -- fila elegida en el mismo paso en que se elige, asi que no queda hueco entre
  -- el SELECT y el UPDATE: el borrado de esa fila -- delete_user_data o la
  -- cascada desde auth.users, los dos unicos caminos que NO toman la llave de
  -- mando -- ya no puede colarse en medio. Si la fila se borra o sale mientras
  -- tanto, LockRows la descarta y devuelve la SIGUIENTE candidata, que es
  -- exactamente lo que hay que hacer. Por eso ya no hace falta ningun
  -- IF NOT FOUND: v_relevo NULL significa "no queda nadie", nunca "fallo el
  -- UPDATE", y archivar deja de ser un efecto colateral de una carrera perdida.
  SELECT m.user_id INTO v_relevo
    FROM community_members m
    LEFT JOIN profiles pf ON pf.id = m.user_id
   WHERE m.community_id = p_community_id
     AND m.user_id <> p_saliente
     AND m.left_at IS NULL
   ORDER BY COALESCE(pf.is_hidden, FALSE), (m.role = 'moderator') DESC, m.joined_at ASC, m.user_id ASC
   LIMIT 1
     FOR UPDATE OF m;

  IF v_relevo IS NULL THEN
    UPDATE communities
       SET archived_at = COALESCE(archived_at, now()), owner_id = NULL
     WHERE id = p_community_id;
  ELSE
    UPDATE community_members SET role = 'owner'
     WHERE community_id = p_community_id AND user_id = v_relevo;
    UPDATE communities c SET owner_id = v_relevo WHERE c.id = p_community_id
    RETURNING CASE WHEN c.archived_at IS NULL AND NOT c.is_hidden THEN c.nombre END INTO v_nombre;

    -- comunidad_notifica se traga sus errores: un aviso que falla no deshace
    -- la salida ni el borrado de la cuenta. Tampoco espera a nadie: el perfil
    -- ya lo tomo la llave foranea de owner_id. Oculta o archivada no se avisa,
    -- porque no hay nada que abrir.
    IF v_nombre IS NOT NULL THEN
      PERFORM public.comunidad_notifica(
        v_relevo, 'comunidad_moderador', 'Ahora administras una comunidad',
        'Quien administraba la comunidad ' || v_nombre || ' se fue. Ahora la administras tú.',
        jsonb_build_object('community_id', p_community_id));
    END IF;
  END IF;
END;
$function$;

COMMENT ON FUNCTION public.comunidad_traspasa_mando(uuid, uuid) IS
  'EL UNICO relevo cuando quien administra se va: lo llaman la rama SALIR de alternar_membresia_comunidad, el trigger comunidad_releva_mando y delete_user_data (pasarsela a alguien es pasar_mando_comunidad). Toma la llave comunidad:mando:<id> y elige con FOR UPDATE, asi que la fila no puede desaparecer entre elegir y coronar: primero quien modera y luego los demas miembros, en cada grupo el mas antiguo, y al final las cuentas suspendidas. Si ya hay otra persona al mando no hace nada. Le avisa a quien la hereda si la comunidad esta a la vista; si el aviso falla, el relevo sigue. Si no queda nadie vivo, y SOLO en ese caso, archiva la comunidad y pone owner_id a NULL: archivar una comunidad con gente dentro no tiene vuelta atras en producto. No se concede a ningun rol: la llaman funciones SECURITY DEFINER y un trigger.';

-- Cuerpo de 20261222235000, con el permiso mirado ya con la llave.
CREATE OR REPLACE FUNCTION public.nombrar_moderador_comunidad(
  p_community_id uuid,
  p_user_id      uuid
)
returns jsonb
language plpgsql
volatile security definer
set search_path to 'public'
as $function$
DECLARE
  v_viewer UUID;
  v_rol    TEXT;
  v_n      INT;
  v_nombre TEXT;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT vicino_guard.cuenta_suspendida()) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = v_viewer THEN
    RAISE EXCEPTION 'Quien manda ya modera.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('comunidad:mando:' || p_community_id::text, 0));

  -- Con la llave ya tomada: quien paso la comunidad mientras esto esperaba ya
  -- no nombra a nadie, y menos a quien la acaba de recibir.
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede nombrar moderadores.' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_rol
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.user_id = p_user_id AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa persona no es miembro de la comunidad.' USING ERRCODE = 'P0002';
  END IF;

  IF v_rol <> 'moderator' THEN
    SELECT count(*) INTO v_n
      FROM community_members m
     WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';
    IF v_n >= public.comunidades_limite('moderadores_por_comunidad') THEN
      RAISE EXCEPTION 'Una comunidad puede tener hasta % moderadores.',
                      public.comunidades_limite('moderadores_por_comunidad')
        USING ERRCODE = '23514';
    END IF;

    -- Cuota por quien nombra, en cualquiera de sus comunidades: el bucle
    -- quitar/nombrar contra una misma persona era una manguera de
    -- notificaciones sin freno en la base.
    SELECT count(*) INTO v_n
      FROM community_post_quota q
     WHERE q.user_id = v_viewer AND q.tipo = 'moderador'
       AND q.created_at > now() - interval '24 hours';
    IF v_n >= public.comunidades_limite('moderadores_24h') THEN
      RAISE EXCEPTION 'Solo puedes nombrar % moderadores en 24 horas.',
                      public.comunidades_limite('moderadores_24h')
        USING ERRCODE = '23514';
    END IF;

    UPDATE community_members SET role = 'moderator'
     WHERE community_id = p_community_id AND user_id = p_user_id AND left_at IS NULL;

    INSERT INTO community_post_quota (user_id, tipo) VALUES (v_viewer, 'moderador');

    IF NOT public.hay_bloqueo_con(p_user_id) THEN
      SELECT c.nombre INTO v_nombre FROM communities c WHERE c.id = p_community_id;
      PERFORM public.comunidad_notifica(
        p_user_id, 'comunidad_moderador', 'Ahora eres moderador',
        'Te nombraron moderador de ' || COALESCE(v_nombre, 'una comunidad'),
        jsonb_build_object('community_id', p_community_id));
    END IF;
  END IF;

  SELECT count(*) INTO v_n
    FROM community_members m
   WHERE m.community_id = p_community_id AND m.left_at IS NULL AND m.role = 'moderator';

  RETURN jsonb_build_object('community_id', p_community_id, 'user_id', p_user_id,
                            'role', 'moderator', 'moderadores_count', v_n);
END;
$function$;

-- Cuerpo de 20260912240000, con el aviso a quienes esperaban.
CREATE OR REPLACE FUNCTION public.editar_visibilidad_comunidad(
  p_community_id uuid,
  p_privada      boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_viewer UUID;
  v_actual BOOLEAN;
  v_nombre TEXT;
  v_oculta BOOLEAN;
  v_esperaban UUID[];
  v_canceladas INT := 0;
  v_avisadas INT := 0;
BEGIN
  v_viewer := (SELECT auth.uid());
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Necesitas iniciar sesion.' USING ERRCODE = '42501';
  END IF;
  IF p_community_id IS NULL OR p_privada IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM profiles pf WHERE pf.id = v_viewer AND pf.is_hidden) THEN
    RAISE EXCEPTION 'Tu cuenta esta suspendida.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_members m
                  WHERE m.community_id = p_community_id AND m.user_id = v_viewer
                    AND m.left_at IS NULL AND m.role = 'owner') THEN
    RAISE EXCEPTION 'Solo quien administra la comunidad puede cambiar su visibilidad.' USING ERRCODE = '42501';
  END IF;

  SELECT c.es_privada, c.nombre, c.is_hidden INTO v_actual, v_nombre, v_oculta
    FROM communities c WHERE c.id = p_community_id AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa comunidad no esta disponible.' USING ERRCODE = 'P0002';
  END IF;

  IF v_actual IS DISTINCT FROM p_privada THEN
    UPDATE communities SET es_privada = p_privada WHERE id = p_community_id;
  END IF;

  -- Publica: las pendientes ya no tienen sentido (se entra con un toque) y el
  -- panel no ensena la cola en publicas. Se cancelan, tambien si ya era
  -- publica (idempotente y limpia restos).
  IF NOT p_privada THEN
    WITH canceladas AS (
      UPDATE community_join_requests r
         SET status = 'cancelada', resolved_at = now()
       WHERE r.community_id = p_community_id AND r.status = 'pendiente'
      RETURNING r.user_id
    )
    SELECT count(*), array_agg(k.user_id) FILTER (WHERE NOT public.hay_bloqueo_con(k.user_id))
      INTO v_canceladas, v_esperaban
      FROM canceladas k;

    -- A quien esperaba se le avisa que ya puede entrar. Con la comunidad
    -- oculta, o con un bloqueo de por medio, no podria: no se le dice.
    IF NOT v_oculta THEN
      v_avisadas := public.comunidad_notifica_varios(
        v_esperaban, 'comunidad_solicitud_resuelta', 'Ya puedes entrar a ' || v_nombre,
        'Ahora es pública: ya no hace falta que te acepten.',
        jsonb_build_object('community_id', p_community_id));
    END IF;
  END IF;

  RETURN jsonb_build_object('id', p_community_id, 'es_privada', p_privada,
                            'solicitudes_canceladas', v_canceladas, 'avisadas', v_avisadas);
END;
$function$;

COMMENT ON FUNCTION public.editar_visibilidad_comunidad(uuid, boolean) IS
  'Cambia es_privada. Solo el mando (owner en su fila viva), cuenta no suspendida, comunidad no archivada. Idempotente: pedir el valor que ya tiene no hace nada. Al abrir (p_privada = false) cancela las solicitudes pendientes, porque en una publica se entra directo y el panel no ensena la cola, y avisa a quienes las enviaron que ya pueden entrar: a nadie si la comunidad esta oculta, ni a quien tenga un bloqueo con quien la administra. avisadas dice a cuantas personas les llego.';

REVOKE ALL ON FUNCTION public.buscar_comunidades(text, double precision, double precision, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.buscar_comunidades(text, double precision, double precision, integer) TO authenticated;
REVOKE ALL ON FUNCTION public.pasar_mando_comunidad(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pasar_mando_comunidad(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.comunidad_traspasa_mando(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.nombrar_moderador_comunidad(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nombrar_moderador_comunidad(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.editar_visibilidad_comunidad(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.editar_visibilidad_comunidad(uuid, boolean) TO authenticated;

DO $verifica$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('public.buscar_comunidades(text,double precision,double precision,integer)', '399136a2796642a61693a251fc131724', TRUE),
      ('public.pasar_mando_comunidad(uuid,uuid)', '08a6747acdd62bd0daf33e6a1933a3c9', TRUE),
      ('public.comunidad_traspasa_mando(uuid,uuid)', 'c9ab41053b3fefd35892a701be037cf5', FALSE),
      ('public.nombrar_moderador_comunidad(uuid,uuid)', 'f408c6a38cbab83d4c9c8e4abe4fec20', TRUE),
      ('public.editar_visibilidad_comunidad(uuid,boolean)', '9b778d29390911d0939fae9d892556a0', TRUE)
    ) AS t (firma, nueva, con_sesion)
  LOOP
    -- Corren como su dueño: tiene que ser el de las tablas, que es a quien RLS no le esconde filas.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = v.firma::regprocedure AND p.prosecdef AND p.proconfig IS NOT NULL
                      AND md5(replace(p.prosrc, chr(13), '')) = v.nueva
                      AND p.proowner = (SELECT t.relowner FROM pg_catalog.pg_class t
                                         WHERE t.oid = 'public.community_members'::regclass))
       OR has_function_privilege('anon', v.firma, 'EXECUTE')
       OR has_function_privilege('authenticated', v.firma, 'EXECUTE') <> v.con_sesion THEN
      RAISE EXCEPTION '% no quedó como debe', v.firma;
    END IF;
  END LOOP;

  -- Una búsqueda de verdad, con ubicación y sin ella, como una cuenta cualquiera. Si falla, no se aplica nada.
  -- Solo claim.sub: request.jwt.claims se quedaría vacío en esta conexión, y hay funciones que lo leen como jsonb.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  PERFORM b.id FROM public.buscar_comunidades('vecinos', 19.0437, -98.1987) b;
  PERFORM b.id FROM public.buscar_comunidades('vecinos') b;
  PERFORM set_config('request.jwt.claim.sub', '', true);
END
$verifica$;

NOTIFY pgrst, 'reload schema';
