-- Solo en la base desechable: ahi las fotos viven en http://127.0.0.1:54321, y la funcion pide https.
DO $foto$
DECLARE
  v_antes text := pg_get_functiondef('vicino_guard.create_purchase_request_v2(uuid,text,float8,float8,text[],text,numeric,text,integer)'::regprocedure);
  v_ahora text := replace(v_antes, $r$'^https://'$r$, $r$'^(https://|http://127[.]0[.]0[.]1:54321/)'$r$);
BEGIN
  IF v_ahora = v_antes THEN
    RAISE EXCEPTION 'cambio la regla de la foto de una solicitud';
  END IF;
  EXECUTE v_ahora;
END
$foto$;
