-- Reversion de 20261230004000_habilitar_pagos_nuevos_productos.sql.
-- Quita las 12 filas nuevas de public.pagos_categorias y deja intactas las 30 originales.
-- No borra ordenes ya creadas ni categorias del catalogo.
-- Sin BEGIN/COMMIT: la transaccion la pone quien la aplica.

SET LOCAL lock_timeout = '5s';

DELETE FROM public.pagos_categorias
 WHERE slug IN (
   'abarrotes',
   'flores',
   'calzado',
   'papeleria',
   'productos-limpieza',
   'empaques-desechables',
   'autopartes-accesorios',
   'instrumentos-musicales',
   'videojuegos-consolas',
   'materiales-construccion-menudeo',
   'bicicletas-movilidad',
   'coleccionables'
 );

DELETE FROM supabase_migrations.schema_migrations
 WHERE version = '20261230004000';
