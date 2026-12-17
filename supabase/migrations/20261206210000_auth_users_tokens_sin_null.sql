-- Auth de Supabase lee estas columnas de auth.users como texto y no acepta
-- NULL. Con una sola cuenta en NULL, auth.admin.listUsers() falla entero con
-- «Database error finding users». Es lo que vio /admin/users (VICINO-WEB-1R):
-- el panel siguió, pero solo con los datos de los perfiles.
--
-- Las cuentas creadas con un INSERT directo, como las de supabase/seed-v2.sql
-- y supabase/seed-dev.sql, dejaban en NULL recovery_token,
-- email_change_token_new y email_change. Cuando no hay token, Auth guarda '',
-- así que '' es el valor que el mismo Auth pondría: la cuenta no cambia en nada.
--
-- Solo toca las filas con algún NULL; correrla otra vez no hace nada.
UPDATE auth.users
SET
  confirmation_token = COALESCE(confirmation_token, ''),
  recovery_token = COALESCE(recovery_token, ''),
  email_change_token_new = COALESCE(email_change_token_new, ''),
  email_change_token_current = COALESCE(email_change_token_current, ''),
  email_change = COALESCE(email_change, ''),
  phone_change = COALESCE(phone_change, ''),
  phone_change_token = COALESCE(phone_change_token, ''),
  reauthentication_token = COALESCE(reauthentication_token, '')
WHERE confirmation_token IS NULL
   OR recovery_token IS NULL
   OR email_change_token_new IS NULL
   OR email_change_token_current IS NULL
   OR email_change IS NULL
   OR phone_change IS NULL
   OR phone_change_token IS NULL
   OR reauthentication_token IS NULL;
