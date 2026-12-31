-- Lo mismo que huellas.sql, con el detalle de lo que podria no coincidir.
select 'DETALLE gt ' || table_name || '=' || string_agg(case grantee when 'anon' then 'a' else 'u' end || left(privilege_type, 1), '' order by grantee, privilege_type)
  from information_schema.table_privileges where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE') group by table_name order by table_name;
select 'DETALLE cron ' || jobname || ' ' || schedule from cron.job order by jobname;
select 'DETALLE pol ' || schemaname || '.' || tablename || ': ' || count(*) || ' ' || left(md5(string_agg(policyname, ',' order by policyname collate "C")), 6)
  from pg_policies where schemaname in ('public', 'storage') group by schemaname, tablename order by 1;
select 'DETALLE fn ' || left(md5(s || replace(b, chr(13), '')), 6) || ' ' || s
  from (select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' s, p.prosrc b from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')) f order by s collate "C";
