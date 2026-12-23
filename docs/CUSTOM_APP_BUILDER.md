# Custom App Builder (Phase 5, spec §10 + §18.10)

Describe a small custom app to Urbis AI (one prompt surface;
no separate Studio since Dec 19, `c7bdd69`) → reviewable plan → draft →
test → publish → rollback. Built **on the existing custom modules /
records store** (`custom_modules` / `custom_records`, CRM depth) —
no duplicate schema engine, no second record store.

## Lifecycle (Urbis build project, type `custom_app`)

1. **Plan** — `planCustomApp(brief)` (deterministic own engine, no
   paid API): domain blueprints (rental, library, fleet, clinic,
   admissions, assets, events, hiring) or entities parsed from the
   brief itself. The plan shows entities, fields (text/textarea/
   number/currency/date/select/checkbox/email/phone/**lookup**),
   relationships, list/detail views, form fields, dashboard widgets,
   per-entity permissions, suggested workflows, assumptions and
   questions. **Nothing is created at plan stage.**
2. **Build draft** — entities become `custom_modules` rows with
   `status='draft'` grouped by `app_key`. Already-published entities
   only get `draft_fields`/`draft_config`; the live schema is
   untouched. A slug owned by an unrelated module is suffixed, never
   overwritten. Drafts are manager-only in the UI; no live records
   can be added to a draft.
3. **Preview/test** — sample records are seeded only in the isolated
   test environment (`environment='test'`, `is_sample=true`, titles
   `[Sample] …`; a DB check forbids live samples). Test mode on the
   module page (`?test=1`, managers only) shows test records and the
   draft schema. Samples never appear in live lists, global search,
   Reports analytics or Urbis tools, and never fire workflows/events.
4. **Publish** — explicit button. Validation gate, then a schema diff
   vs the live schema: additive changes publish freely; **destructive
   changes** (remove entity/field, change field type, drop a select
   option, tighten required, widen permissions) are listed and block
   publish until the “I approve these destructive changes” tick.
   Removed entities are **archived, never deleted**; removed fields
   keep their stored values. Each publish bumps the entity version
   and snapshots the app into `builder_versions`. Suggested
   workflows are installed **inactive** for review in Automation.
5. **Rollback** — any version snapshot restores into the **draft**;
   publishing the rollback goes through the same destructive gate.
6. **Chat edits** — “add a furnishing field to Properties”, “remove
   the address field”, “add a Brokers entity”, “make phone required”
   become apply/discard proposals against the plan + draft.

Urbis-created single modules are also drafts now (publish from the
modules list). Manually created modules (human, explicit form) stay
published as before.

## Exposure (all permission-filtered)

- **Global search** (`/api/search`): live records of published
  modules whose per-entity view permission allows the role.
- **Automation**: `custom_record.created` / `.updated` /
  `.deleted` triggers (existing workflow engine; conditions can
  match `module_slug` or field values). Record create/update/
  delete emit domain events → outbox → workflows (Dec 22
  Phase 2/4); the `.deleted` trigger needs migration
  `20261222110000_custom_record_deleted_trigger.sql` applied
  before such a workflow can be saved.
- **Analytics**: module-page dashboard widgets (count / group-by /
  sum) and a Reports “Custom modules & apps” section — live only.
- **Urbis tools**: `custom.search_records` (read) and
  `custom.create_record` (approval-bound write) in the typed tool
  registry; identity keys stripped, draft modules refused, values
  validated against published fields, per-entity permissions
  re-checked at preview and execution.

Permissions layer: workspace RLS (member read / editor write,
unchanged) → custom-role CRM access (can only narrow) → per-entity
view/edit/delete role lists (owner/admin never locked out, viewer
never edits). Lookup values must point at a record in the same
workspace.

## Migration

`20261219170000_custom_apps.sql` (additive, idempotent,
Postgres-verified: 147 tables / 530 policies, RLS on
`custom_modules`/`custom_records`/`workflows`, anon revoked):
`custom_modules` gains status/app_key/draft_fields/draft_config/
config/version/published_at (existing modules default `published`);
`custom_records` gains environment/is_sample/related_record_id;
workflow trigger check widens. Pre-migration, live records keep
working and draft/test actions report the migration file. Setup page
probes the new column.

## Honest limits

- Plan generation is a deterministic blueprint/parser, not an LLM:
  unusual domains get inferred entities/fields to refine in review.
- Permissions are app-layer (on top of RLS), not per-entity RLS
  policies; a member with direct API access is still bound by
  workspace RLS only.
- No per-entity custom detail-page layout designer; detail view is
  the field list. Dashboard widgets are count/group-by/sum only.
- Dec 22 Phase 2 added the expression/computed/visibility
  engine, visual schema editor, screens/dashboard and
  roles/validation; record updated/deleted events now fire
  (the old "only creation fires" limit is gone).
- Live behaviour pending ram applying the migrations
  (Dec 19 + Dec 22 lists in `docs/IMPLEMENTATION_STATUS.md`)
  and retesting.

## Phase 7 depth (Dec 23)

- **File fields** (`file`): real uploads to the existing private
  `org-files` bucket under `<org>/custom/<module>/<uuid>-<name>`,
  extension allowlist + per-field accept list/size cap (≤25 MB),
  signed-URL download on the record page, replaced/deleted record
  files removed. Crafted paths (other workspace, traversal, URL)
  never validate.
- **Many-to-many** (`many-to-many`): record-id arrays in values plus
  the `custom_record_links` junction (RLS + integrity guard:
  same workspace, live never links test/sample), reverse related
  lists, sample links test→test only.
- **Formulas**: arithmetic plus `IF`, `COALESCE`, text
  (`CONCAT/UPPER/LOWER/LEN/LEFT/RIGHT/CONTAINS`, `&`), date
  (`TODAY/DAYS_BETWEEN/DATE_ADD/YEAR/MONTH/DAY`, date−date,
  date+days), comparisons, `LOOKUP(field, "key")`,
  `SUM/COUNT/AVG/MIN/MAX_RELATED("entity", "field")` rollups over
  child records and `*_LINKED` over many-to-many targets. Context
  is loaded org/environment-scoped in service.ts; without context
  aggregates are blank, never guessed. Computed values may be
  text/date/boolean, not only numbers.
- **Conditional rules**: `visibleIf` (incl. `endsWith`),
  `requiredIf`, per-field `editableRoles` (non-editors keep the
  stored value). A DB trigger additionally refuses authenticated
  writes that set a field the role may not see/edit, and
  `custom_records_visible(module, env, limit)` returns rows with
  restricted keys stripped for direct-API readers.
- **Approvals**: `config.approval` opens a `custom_app_approvals`
  request on live create/update (status-field aware); approver
  roles decide on the record page (nobody approves their own
  request except owner/admin), decision writes the status value
  back and fires `custom_record.updated`. Schema-change approval
  requests carry the diff; deciding never auto-publishes.
- **Reports/charts**: `config.reports` (count/group_by/sum/avg/
  min/max/monthly, bar/line/pie/number) rendered on the dashboard
  over live records only, with sensible defaults; CSV shaping in
  `phase7.ts:reportToCsv`. Dashboard widgets also gained
  avg/min/max/monthly.
- **Workflows**: config workflow specs validate trigger/action
  against the existing Automation engine, install inactive with
  module + optional field conditions and action params.
- **API/webhooks**: `GET/POST /api/v1/custom-records` (API-key,
  published modules, live only, same checked write path);
  `custom_record.created/updated/deleted` are outbound-webhook
  events through the existing outbox/signer (Settings picker).
- **Versioning**: publish snapshots schema into
  `custom_schema_versions` (DB trigger snapshots any published
  schema write); Design tab lists versions and restores one into
  the draft, publish gate reapplies.
- **Sample isolation** is verified, not assumed:
  `phase7.ts:verifySampleIsolation` flags sample-not-test and
  live→test links; reports/analytics/search exclude samples.

Migration: `20261223261000_phase7_custom_apps.sql` (additive;
junction/approvals/versions tables with RLS + grants, field guard,
stripped-values RPC, webhook event widening, `notify pgrst`).
Pre-migration, many-to-many/approval saves that need the new
tables fail honestly naming the migration; other record saves
keep working.

Phase 7 honest limits: raw PostgREST `SELECT values` can still
read restricted field keys for a role allowed to view the record
(RLS cannot strip JSONB keys; the RPC + write guard are the
DB-enforced paths — closing the raw read needs column revoke +
migrating every authenticated reader). Storage policies are
workspace-member scoped, so a member who learns a file path could
fetch it outside the field-visibility check. Related rollups read
at most 500 child records. Schema approval does not replace the
explicit publish tick. Reports render over the module page's
fetched record window.
