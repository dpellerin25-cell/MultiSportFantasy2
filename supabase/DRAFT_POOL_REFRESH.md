# Refresh an existing startup draft

This privileged administrator CLI replaces the Fantrax portion of an unstarted
startup draft using an already imported, validated five-sport snapshot. No migration
is required. It never creates or starts a draft, changes its order/timer/rules,
updates rosters or standings, sends emails, or changes the ranking snapshot.

Prospect rows remain unchanged. Exact player IDs and normalized same-sport names
are checked for conflicts. Possible matches block apply; they are not automatically
merged. Prospects tied to the old import also block refresh pending identity review.
Name checks cannot identify every spelling variation; inspect the added-player list.

## Codespaces rollout

Transfer the new scripts/tests to Codespaces through the normal reviewed Git
workflow, then run from the repository root:

```bash
node supabase/tests/draft-pool-refresh.test.mjs
export DRAFT_TEST_CONFIRM=tgvuntuhdqucazpoxrrg
export TRADE_ROSTER_PROJECT_REF=tgvuntuhdqucazpoxrrg
export FANTRAX_RENEWAL_CONFIRM=tgvuntuhdqucazpoxrrg
export NODE_EXTRA_CA_CERTS="$HOME/.config/multisport-draft/supabase-ca.crt"
# DRAFT_TEST_DATABASE_URL must already be privately configured.
export TRADE_ROSTER_DATABASE_URL="$DRAFT_TEST_DATABASE_URL"
node supabase/tests/yearly-renewals.mjs export /tmp/fantrax-runtime.json
export FANTRAX_CONNECTIONS_FILE=/tmp/fantrax-runtime.json

node supabase/tests/refresh-draft-pool.mjs --preview \
  9a7fe493-18e6-4283-90dd-71ca4639a2de \
  520fed73-906f-466e-80f2-8ee0bf48a2f8 \
  > /workspaces/draft-evidence/pool-refresh-preview.json
```

Inspect the JSON only after a successful exit. Review `can_apply`, `conflicts`,
`added`, `removed`, `changed` and `settings`. Change arrays use `change_fields`
as their column labels. Expect 17,202 regular players and 89 preserved prospects
for this capture, plus the existing 80 rounds, 11 participants and 60-second timer.
Review removals carefully; the old and new snapshots remain immutable history.

Apply only the reviewed preview hash (replace APPROVAL_HASH):

```bash
node supabase/tests/refresh-draft-pool.mjs --apply \
  9a7fe493-18e6-4283-90dd-71ca4639a2de \
  520fed73-906f-466e-80f2-8ee0bf48a2f8 \
  APPROVAL_HASH
```

The transaction removes only ordinary pool rows, replaces their snapshot, increments
the draft revision once, and writes an `admin_pool_refresh` audit event including
the preview and changes. Existing events remain. A failure rolls back all changes.
The draft row lock serializes against start/configuration/pick commands; the shared
prospect advisory lock serializes against attachment. A changed preview is rejected.
An exact retry returns its committed receipt without mutating anything, even if the
draft has subsequently started; check `current_status` and `current_import_id` on retries.
After an uncertain connection loss, retry the identical apply command.

Refresh the website and inspect all five tabs, the Prospects tab, order and timer.
No deployment is needed for the database update itself. Do not run setup-draft
again or manually change draft import IDs. A rollback to an older snapshot is
intentionally not supported by this tool.

## Validation limits

The offline test uses all real migrations and covers read-only preview, add/remove/
change reporting, unchanged prospect rows, stale approval, conflicts, audit-failure
rollback, exact retries, older imports, started drafts, pick slots and owner denial.
Hosted preview/apply and independent PostgreSQL-session contention still need
Codespaces/hosted validation. No live database is used by the offline test.
