-- =====================================================================
-- YourBizz migration 13 — Forms depth (additive, idempotent).
-- Existing migrations untouched. Legacy fixed-field forms keep working:
-- when fields = '[]' the public page renders the classic 5 fields.
-- =====================================================================

alter table public.web_forms
  add column if not exists fields jsonb not null default '[]'::jsonb,
  add column if not exists theme jsonb not null default '{}'::jsonb,
  add column if not exists display_mode text not null default 'classic'
    check (display_mode in ('classic', 'card')),
  add column if not exists submit_label text,
  add column if not exists closes_at timestamptz,
  add column if not exists submission_limit integer
    check (submission_limit is null or submission_limit > 0),
  add column if not exists notify_email text,
  add column if not exists respondent_email boolean not null default false;

alter table public.form_submissions
  add column if not exists answers jsonb not null default '{}'::jsonb,
  add column if not exists score integer;

create index if not exists form_submissions_form_idx
  on public.form_submissions (form_id, created_at desc);

select 'YourBizz forms-depth migration applied successfully' as status;
