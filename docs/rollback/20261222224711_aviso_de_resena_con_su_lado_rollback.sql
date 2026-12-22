-- Reversion de 20261222224711_aviso_de_resena_con_su_lado. Se corre a mano, como postgres.
--
-- Devuelve notify_new_review al cuerpo que tenia produccion el 22-dic-2026 (el de
-- 20260411000002 con el cambio de 20261003213000). Los avisos guardados mientras tanto
-- conservan su review_type y siguen abriendo su pantalla. No hace falta tocar la app.
--
-- Sin BEGIN/COMMIT: la transaccion la pone quien la corre. Se puede repetir.

DO $preflight$
DECLARE
  v_cuerpo text;
BEGIN
  SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) INTO v_cuerpo
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.notify_new_review()');
  IF v_cuerpo IS NULL
     OR v_cuerpo NOT IN ('cf4fb6d060ab903625c36194f1fc7d91', '5f9b35d611f55ec9e88c6b92c34ae002') THEN
    RAISE EXCEPTION 'notify_new_review no es la conocida (%): otra migracion la cambio despues; no se revierte',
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
    jsonb_build_object('review_id', NEW.id, 'sale_id', NEW.sale_confirmation_id)
  );
  RETURN NEW;
END;
$$;

-- Si el texto llego estropeado, por ejemplo por los acentos, se detiene aqui.
DO $verify$
BEGIN
  IF (SELECT md5(regexp_replace(p.prosrc, '\s+', '', 'g')) FROM pg_proc p
       WHERE p.oid = 'public.notify_new_review()'::regprocedure) <> 'cf4fb6d060ab903625c36194f1fc7d91' THEN
    RAISE EXCEPTION 'notify_new_review no quedo como se espera';
  END IF;
END
$verify$;
