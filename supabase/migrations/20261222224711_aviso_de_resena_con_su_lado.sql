-- El aviso de una reseña dice si llego por una venta o por una compra.
--
-- El panel de quien vende (/seller/reviews) solo enseña las reseñas de sus clientes. La que
-- recibe por algo que compro sale en su perfil, y su aviso lo mandaba al panel, donde no esta:
-- solo guardaba review_id y sale_id. Desde aqui guarda tambien review_type, y
-- apps/web/lib/notificaciones/destino.ts lo usa para abrir la pantalla que si la enseña.
--
-- Que NO cambia: a quien avisa, el texto, los permisos ni el disparador. Los avisos ya
-- guardados no dicen el lado y abren lo mismo que antes.
--
-- Orden con la app: cualquiera. Mientras falte una de las dos, todo sigue como antes.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica. Se puede repetir.
-- Reversion: docs/rollback/20261222224711_aviso_de_resena_con_su_lado_rollback.sql
-- Prueba: scripts/test-aviso-de-resena-sql.ts

-- 20261003213000 reescribio esta funcion dentro de la base: su cuerpo vigente ya no es el de
-- 20260411000002, y de el parte el de abajo (la reversion lo guarda). md5 sin espacios del
-- vigente el 22-dic-2026 y del nuevo; con cualquier otro se detiene.
DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.notify_new_review()');
  IF v_cuerpo IS NULL
     OR v_cuerpo NOT IN ('cf4fb6d060ab903625c36194f1fc7d91', '5f9b35d611f55ec9e88c6b92c34ae002') THEN
    RAISE EXCEPTION 'notify_new_review no es la conocida (%): parte de su cuerpo vivo y rehaz esta migracion',
      coalesce(v_cuerpo, 'no existe');
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.notify_new_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reviewer_name TEXT;
BEGIN
  SELECT public.profile_public_name(nombre, es_vendedor, seller_type, nombre_negocio) INTO v_reviewer_name FROM profiles WHERE id = NEW.reviewer_id;

  PERFORM create_notification(
    NEW.reviewed_id, 'review_reminder',
    'Nueva reseña',
    COALESCE(v_reviewer_name, 'Alguien') || ' te dejó una reseña de ' || NEW.rating || ' estrellas',
    jsonb_build_object('review_id', NEW.id, 'sale_id', NEW.sale_confirmation_id, 'review_type', NEW.review_type)
  );
  RETURN NEW;
END;
$$;

-- Si el texto llego estropeado, por ejemplo por los acentos, se detiene aqui.
DO $verify$
BEGIN
  IF (SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_proc p
       WHERE p.oid = 'public.notify_new_review()'::regprocedure) <> '5f9b35d611f55ec9e88c6b92c34ae002' THEN
    RAISE EXCEPTION 'notify_new_review no quedo como se espera';
  END IF;
END
$verify$;
