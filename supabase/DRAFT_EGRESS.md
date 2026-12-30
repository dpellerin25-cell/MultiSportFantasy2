# Draft day traffic

Run from the repository root using Node 24 with the test dependencies installed.

```sh
node supabase/tests/autodraft.test.mjs --egress
node supabase/tests/draft-upload-batch.test.mjs
node supabase/tests/backup.test.mjs
```

The simulation samples JSON response bodies for 880 picks using one commissioner
view as a proxy for 11 browsers. It compares merged updates with the authoritative
board, checks access and simulates 15-second polling over six hours. The board
estimate includes an initial load and completion. Additional tabs, reconnects,
searches, player pages, queues, HTTP headers, Realtime traffic, other applications
and compression can change the actual metered total.

## Rollout

1. Merge the web changes and migration. In the linked Codespace check the
   target and pending migrations with `npx supabase db push --remote --dry-run`.
   If only `202612300001_draft_sync.sql` is pending on the intended project,
   run `npx supabase db push --remote`. Existing clients can keep using draft_state.
2. Reload the website after deployment. In browser developer tools open Network,
   filter for draft_sync and wait 30 seconds. Expect one full board followed by
   small clock responses when idle. If you see draft_state instead, check that
   the migration and Vercel deployment are current and reload the page.
3. Check the transferred bytes in the Network panel and Supabase usage before
   and after a separate rehearsal. Do not start the actual draft to test this.
   The hosted Node rehearsal uses draft_state and does not measure the web client.

## Optional backup batching

Each export reads a full PostgreSQL dump, including historical checkpoint rows.
The local estimate counts only repeated checkpoint JSON in those dumps, assuming
five-minute checks and evenly timed rounds. Additional pending checkpoint reads,
other tables, dump formatting, retries and daily jobs are outside this estimate.
Compressed R2 object size does not measure the database transfer.

To opt in, set the GitHub Actions repository variable BATCH_DRAFT_UPLOADS to
true. Keep BACKUPS_ENABLED and DRAFT_BACKUPS_ENABLED enabled. The scheduled
workflow still checks every five minutes. It exports all pending checkpoints
when at least five are pending, the oldest has waited 20 minutes, or a pending
checkpoint is initial, terminal or belongs to a draft that is no longer running.
Scheduler delays, job runtime and failures can extend the off-site recovery gap.
No checkpoint is pruned or acknowledged until its upload is verified.

To flush immediately, manually run Encrypted league backups with mode drafts.
To restore the previous schedule, remove BATCH_DRAFT_UPLOADS or set it to false.
Daily and manual backups are unchanged.
