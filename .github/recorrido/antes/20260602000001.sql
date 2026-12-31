-- En produccion estas tres politicas nacieron en el panel; la migracion las cambia y luego se retiran.
create policy "Owner delete media" on public.media_assets for delete to authenticated using (false);
create policy "Owner insert media" on public.media_assets for insert to authenticated with check (false);
create policy "Owner update media" on public.media_assets for update to authenticated using (false);
