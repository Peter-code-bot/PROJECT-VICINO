with t as (
  select 'col' k, c.relname||'.'||a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull as v from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p','v','m') and a.attnum>0 and not a.attisdropped
  union all select 'fn', n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')
  union all select 'trg', c.relname||'.'||t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal
  union all select 'pol', schemaname||'.'||tablename||'.'||policyname from pg_policies where schemaname in ('public','storage')
  union all select 'gt', table_name||':'||grantee||':'||privilege_type from information_schema.table_privileges where table_schema='public' and grantee in ('anon','authenticated') and privilege_type in ('SELECT','INSERT','UPDATE','DELETE')
  union all select 'buck', id||':'||public from storage.buckets
  union all select 'cron', jobname||' '||schedule from cron.job
)
select k||' '||count(*)||' '||md5(string_agg(v, E'\n' order by v collate "C")) from t group by k order by k;
