-- En produccion el cliente escribe products_services columna por columna, sin permiso de tabla, y
-- anon no escribe nada. Las columnas, las que declara 20261206233711_reconciliar_candados_de_columnas.sql.
do $$
declare v text;
begin
  select string_agg(quote_ident(attname), ', ') into v from pg_attribute
   where attrelid = 'public.products_services'::regclass and attnum > 0 and not attisdropped
     and attname in ('allow_appointments', 'appointment_duration_minutes', 'appointment_end_time',
       'appointment_start_time', 'color', 'delivery_radius_km', 'descripcion', 'descripcion_en', 'estado',
       'estatus', 'galeria_imagenes', 'gallery_layout', 'gallery_sizes', 'imagen_principal', 'modo_precio',
       'precio', 'precio_negociable', 'slug', 'sort_order', 'tipo_entrega', 'titulo', 'titulo_en',
       'ubicacion', 'ubicacion_geo', 'updated_at');
  execute 'revoke insert, update on public.products_services from anon';
  execute 'revoke update on public.products_services from authenticated';
  execute format('grant update (%s) on public.products_services to authenticated', v);
end $$;
