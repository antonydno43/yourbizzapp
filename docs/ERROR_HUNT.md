# Error Hunt — Phase 0 (2026-12-22)

Five role agents audited read-only: Pages flows, Urbis per-app, 20+ apps
CRUD/redirects, Automation+Custom Apps substrate, web research
(Wix/Youform/Zoho Zia/Power Apps/Power Automate). Baseline: 1045/1045 tests.
Full evidence in agent reports; this file is the ranked fix list.

> **Status 2026-12-22:** this is the Phase 0 audit record, not
> current state. P0 fixes landed in `3bf05cb`; Phases 1–4
> (`5f00385`, `3c9d597`, `17be006`, `c459915`) addressed the
> P1 themes. Trigger items #18/#19/#22 additionally need ram
> to apply `20261222100000`–`20261222130000`. Nothing is
> live-proven until the retest checklist in
> `docs/IMPLEMENTATION_STATUS.md` passes.

## P0 — wrong action / false success / unsafe

### Pages
1. Theme picker dead on generated pages: editor setTheme leaves old design
   tokens; resolveDesign prefers design.themeKey/tokens → clicking theme (and
   AI "change theme") changes nothing. (page-builder.tsx, generate.ts)
2. Rep/viewer false-success saves/publishes: RLS can_edit_org blocks writes,
   0-row updates reported "Draft saved/Published". Same in Studio actions.
3. Duplicate copies live blocks not draft; Studio unpublished page duplicates
   blank; drops social_image/noindex/connected_form.
4. submitPageEnquiry: service client, caller orgId/pageId, no verifiedPage
   check → lead injection into any workspace/draft page.

### Urbis
5. Do-router hijacks create/generate: "create workflow when invoice paid send
   whatsapp" → whatsapp.send_message; "create website with enquiry form and
   ticket support" → desk.create_ticket; "launch campaign" → campaigns.send;
   "overdue tasks" → invoice_status. Root: do-route checked before parser.
6. Named search lead/deal/task/ticket ignores name, returns counts.
7. Update/delete page/form/module/workflow = dead confirm card (no picker,
   Confirm disabled forever).
8. Short build briefs (<160 chars) become tasks ("TASK build a coffee shop
   website…" → create task).
9. Silent zero/default creates (invoice/deal/product/order/quote ₹0,
   appointment tomorrow, sequence no steps); confirm card can't add missing
   fields.
10. Update target mangling + narrow patch map → confirm-then-fail.

### Apps (false success)
11. Billing cancel lies: Razorpay response ignored, unconditional success.
12. deleteContact/Account/Deal (+toggleWorkflow, toggleTask,
    updateQuoteStatus…) discard result, green "deleted" banner regardless.
13. Quote-accepted event fires even if status save failed.
14. decideApproval half-applies silently (expense/discount writes swallowed).
15. convertLead partial failure → missing deal / duplicate conversion.
16. createInvoice swallows line-item failure; number=count+1 collisions.
17. updateCaseStatus swallows all errors.

### Automation / substrate
18. 7 of 17 workflow triggers not insertable (DB check constraint never
    widened): pos.order_created/settled, inventory.low_stock,
    invoice.payment_recorded, case.assigned/status_changed, campaign.sent.
19. custom_record.updated offered, never emitted.
20. Workflow send_email/send_whatsapp: no DNC/suppression/unsubscribe/opt-in;
    recipient only record.email/phone → invoice/case workflows silently skip.
21. set_lead_status no org_id filter (cross-workspace via webhook record);
    webhook_post SSRF/no guard, full record POSTed.
22. Workflow consumer not idempotent (re-delivery re-sends/re-creates);
    delayed runs unclaimed (double-execute); stale processing rows stranded.

## P1 (selected)
- Pages: deleted pages resurface public (fallback query), autosave leaks
  slug/SEO live, guided wizard lockup on throw + double-Enter double-create,
  autosave silent exceptions/no flush, connected form throws visitor to /f,
  slug collision raw error, blank publish succeeds.
- Urbis: guided questions page-only; duplicate guard lead/contact only; junk
  names for records; name mangling; multi-record collapse; missing intents
  (send invoice, record payment, stock update, leave, wiki…); 4000-char
  silent truncation; finance gate overbroad.
- Apps: 353 throw→crash-page; 105 silent redirects; missing edit/delete for
  contacts/accounts/deal/quote/invoice/product/project/employee/appointment/
  wiki/sequence/templates; no delete confirmation; double-submit; write-only
  tables; team actions invisible.
- Automation: booking/subscriber events no workflow consumer; legacy enquiry
  emits nothing; manual lead/deal doors inline-only (no webhook/timeline);
  API/import/inbound emit nothing; cron daily only; test-run not dry-run;
  conditions single-field; no merge tags; duplicate workflow list.
- Custom apps: no computed fields/visibility/defaults/validation depth; no
  visual schema editor; permissions app-layer only, no editor UI; list 300
  cap, no pagination/sort/kanban; config views ignored by screens.

## Research patterns applied (delta)
- Question only missing high-impact slots; slot schemas per request type;
  recommended option + typed fields + Next/Back + "just build" escape;
  generated-description review step; app-suggestion toggles; question budget
  by brief length. (Wix Aria/Zoho/Youform)
- Power Apps → declarative JSON expression AST (allowlisted ops), action
  lists, form modes as data, gallery row template, two-layer permissions
  (app access vs per-source CRUD scope own/team/org + field visibility).
- Automation: one trigger, trigger conditions pre-run, condition/switch/
  filter/delay, dynamic tokens with sample values, flow checker, test modes
  with dry-run static results, per-step run view + resubmit, approval as
  action type with both branches required.
- Page events: pre-submit (cancellable) vs submitted (server, after
  persistence, idempotency key) vs interaction (consent-gated); canonical
  recipes enquiry/order/booking/newsletter/support.

## Fix order
Phase 0 P0 fixes (4 dev partitions) → Phase 1 tailored questioning →
Phase 2 Power Apps depth → Phase 3 Pages+Automation → Phase 4 integration
matrix sweep → Phase 5 trial harness expansion + proof.
