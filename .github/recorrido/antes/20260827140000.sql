-- Dos indices que en produccion ya existian.
create index if not exists idx_products_services_categoria_id on public.products_services (categoria_id);
create index if not exists idx_appointments_seller_id on public.appointments (seller_id);
