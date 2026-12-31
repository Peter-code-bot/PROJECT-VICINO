-- Los avisos de verdad, que en produccion se colgaron desde el panel. Aqui no salen a ningun lado.
drop trigger if exists push_on_sale_pgnet on public.sale_confirmations;
create trigger push_on_sale_pgnet after insert on public.sale_confirmations for each row execute function public.call_send_push_on_sale();
drop trigger if exists push_on_message_pgnet on public.messages;
create trigger push_on_message_pgnet after insert on public.messages for each row execute function public.call_send_push_on_message();
do $$ begin
  if to_regclass('public.bookings') is not null and not exists (select 1 from pg_trigger where tgname = 'push-on-booking') then
    create trigger "push-on-booking" after insert on public.bookings for each row execute function public.call_send_push_on_booking();
  end if;
end $$;
