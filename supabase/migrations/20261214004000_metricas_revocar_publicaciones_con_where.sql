BEGIN;

-- metricas_privadas.revocar_publicaciones() con WHERE en sus dos UPDATE.
--
-- Por que: PostgREST carga safeupdate en el rol authenticator, y safeupdate
-- rechaza todo UPDATE o DELETE sin WHERE con 21000 "UPDATE requires a WHERE
-- clause", tambien dentro de funciones y triggers. La version de
-- 20261202120000 hacia dos UPDATE sin WHERE: el primero fallaba, el handler
-- intentaba el segundo, que tambien fallaba, y la transaccion entera se caia.
-- Con esa migracion aplicada:
--   * borrar una cuenta con productos falla (delete_user_data borra sus
--     products_services, salta el BEFORE DELETE y la Edge Function
--     delete-account responde 500); visto en staging el 6-dic;
--   * cualquier INSERT, UPDATE o DELETE de cuentas_internas hecho por
--     PostgREST falla igual (trigger metricas_exclusion).
-- El SQL Editor no lo reproduce porque no carga safeupdate.
--
-- El cuerpo es el de 20261202120000, identico en master (51639e53) y en la
-- rama de Alejandro (0377ae5f), y el que esta vivo en staging. Solo cambian
-- los dos WHERE:
--   * publicaciones_cerradas: WHERE NOT revocada OR contenido IS NOT NULL.
--     Cambia exactamente las filas que el UPDATE original cambiaba de valor;
--     las ya revocadas y sin contenido se quedaban igual. No hay triggers
--     sobre esta tabla. Ademas, al borrar N productos de una cuenta, solo el
--     primer disparo escribe filas.
--   * configuracion es de una sola fila (id boolean PRIMARY KEY CHECK(id)):
--     WHERE id.
--
-- Requiere 20261202120000 aplicada antes: crea el esquema, las tablas, la
-- funcion y sus tres triggers, que no se tocan. Sin ella esta migracion falla
-- con "schema metricas_privadas does not exist" y no cambia nada.
-- CREATE OR REPLACE conserva duenio y permisos; el REVOKE y el GRANT de abajo
-- solo repiten los de 20261202120000 para que esta migracion se baste sola.

CREATE OR REPLACE FUNCTION metricas_privadas.revocar_publicaciones() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  -- Erasure/exclusion invalidates frozen projections; it never publishes a
  -- neighboring count from which one erased account could be reconstructed.
  IF TG_TABLE_NAME='users' THEN DELETE FROM metricas_privadas.publicaciones_cerradas WHERE ambito=OLD.id::text; END IF;
  UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL
    WHERE NOT revocada OR contenido IS NOT NULL;
  RETURN OLD;
  EXCEPTION WHEN OTHERS THEN PERFORM metricas_privadas.fallo('revocacion');
    UPDATE metricas_privadas.configuracion SET panel=false WHERE id; RETURN OLD;
END $$;

REVOKE ALL ON FUNCTION metricas_privadas.revocar_publicaciones() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION metricas_privadas.revocar_publicaciones() TO service_role;

COMMIT;
