-- YourBizz: Pages canvas editor — draft vs published, design, settings,
-- enquiry attribution for analytics.
-- Additive + idempotent. Existing migrations untouched. RLS unchanged
-- (pages policies from 20261218180000 already cover new columns; leads
-- policies already cover page_id). Requires 20261218180000 (pages table)
-- and 20261218190000 (views/deleted_at) — both already applied.
--
-- Model: `blocks`/`design` = what the public sees when published.
-- `draft_blocks`/`draft_design` = editor working copy (autosaved).
-- Publish copies draft -> live. Existing pages have NULL drafts, so the
-- editor falls back to live blocks — Salonshop etc. keep working as-is.

alter table public.pages add column if not exists draft_blocks jsonb;
alter table public.pages add column if not exists design jsonb not null default '{}'::jsonb;
alter table public.pages add column if not exists draft_design jsonb;
alter table public.pages add column if not exists social_image_url text;
alter table public.pages add column if not exists noindex boolean not null default false;
alter table public.pages add column if not exists connected_form_slug text;
alter table public.pages add column if not exists published_at timestamptz;

-- Enquiry attribution: which page produced this CRM lead (analytics funnel).
alter table public.leads add column if not exists page_id uuid
  references public.pages(id) on delete set null;
create index if not exists leads_page_idx on public.leads (page_id)
  where page_id is not null;

-- Re-assert table grants (the Dec-18 lesson: tables without GRANTs return
-- 42501 even with correct RLS). Idempotent; RLS still decides rows.
grant select, insert, update, delete on public.pages to authenticated;
grant all on public.pages to service_role;
grant select on public.pages to anon;
grant select, insert, update, delete on public.leads to authenticated;
grant all on public.leads to service_role;

notify pgrst, 'reload schema';

select 'YourBizz Pages canvas migration applied successfully' as status;
