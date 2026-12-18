-- YourBizz: grant fix for Dec-18 tables (checklist_state, ai_actions,
-- ai_patterns, pages). Those migrations created tables + RLS policies but
-- missed the table-level GRANTs every earlier migration includes, so
-- PostgREST returned 42501 "permission denied for table pages".
-- Additive + idempotent. Existing migrations untouched. RLS unchanged:
-- grants only let roles reach the table; policies still decide rows.
do $$
declare t text;
begin
  foreach t in array array['checklist_state','ai_actions','ai_patterns','pages'] loop
    if to_regclass('public.' || t) is not null then
      execute format('grant select, insert, update, delete on public.%I to authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
end $$;

-- Public page rendering: anon may read pages, RLS policy limits rows to
-- published + not deleted only.
do $$
begin
  if to_regclass('public.pages') is not null then
    execute 'grant select on public.pages to anon';
  end if;
end $$;

notify pgrst, 'reload schema';

select 'YourBizz grants fix applied successfully' as status;
