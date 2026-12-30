# Startup autodraft

## Before enabling

Run `node supabase/tests/autodraft.test.mjs` at the repository root. It builds a
fresh in-memory database from migrations and the five saved Fantrax exports.
It simulates 11 owners over 80 rounds, with ten scripted owners and one automatic
team. The test invokes the database worker directly. It never accesses hosted
accounts, sends invitations, runs a real scheduler or uploads to R2.

After merging the change, confirm the linked Supabase project and review
`supabase db push --dry-run`. Apply the reviewed migration with `supabase db push`.
Deploy the matching website. Until the migration is installed, the site keeps the
new controls hidden. Verify `node supabase/tests/configure-live.mjs --status`
reports the existing five-second job and draft.live_updates. Do not add a second job.

## Draft room

1. Each owner signs in and selects **+ Queue** beside available players. Open
   **My private queue** to move a player to the top, move one place, or remove.
   Up to 500 players can be queued. Other owners, including the commissioner,
   cannot view this list through the site. Refresh the queue after editing in
   another tab. Drafted players disappear from the available queue.
2. With migration `202612300003_owner_autodraft.sql`, each owner can choose
   **Turn on autodraft**, then edit the five targets and **Save my sport targets**.
   The commissioner can also open **Commissioner · Autodraft**, select the owner,
   check **Enable autodraft**, set targets totaling 80, and save. Repeat
   only for absent owners. All teams start in manual mode. Fantrax rankings
   must already be attached. Saving a queue alone never enables automatic picks.
3. For enabled owners the worker selects on its next check while running, without waiting for
   the 60-second deadline. No owner browser needs to remain open. A pause
   stops automatic turns. Pause before making time-sensitive changes.
   When a manual startup turn expires, the same selection policy applies once,
   using saved targets or defaults. The next turn remains manual.
4. An owner can choose **Resume manual drafting**. The commissioner can
   also uncheck the box and save. This leaves completed picks in place.
   If a pick has already committed, use the usual pause and undo procedure.
   Disable autodraft before resuming if you want to avoid repeating that pick.

## Selection policy

With migration `202612300002_lineup_protection.sql`, autodraft reserves one
remaining turn per unfilled starter across 48 slots. While spare picks remain,
it follows the queue, including explicitly queued prospects. Once every pick is
needed, it skips queued players who cannot improve starter coverage and looks
for a useful queued player before falling back to rankings. This does not
remove skipped names from the queue. Fallback considers regular players only.
Run `node supabase/tests/autodraft.test.mjs --stress` to exercise a queue
with 400 extra golfers. The suggested targets
are NFL 16, MLB 23, NBA 14, EPL 17 and PGA 10. They guide the next pick
without imposing roster restrictions. Among sports below target, the lowest
ratio of projected count after the pick to target goes first. Ties use the
sport code. Exhausted sports are skipped. Targets can be exceeded if the
queue overrides them or other sports run out.

Ranked players take precedence within the sport. The worker favors unfilled
position groups, then uses sport rank with name and ID for ties. It de-emphasizes
additional quarterbacks after three, goalkeepers after two and pitchers after ten.
Multi-position players can switch slots, but each counts only once. Prospects
never count as starters. Protection applies only to automatic picks. It uses
saved positional eligibility, not injury status or playing time. If too few
turns or eligible players remain, the worker fills as many holes as possible
and relaxes protection when no available player improves coverage.

**Auto** identifies automatic picks. The immutable selection history stores
`method = 'automatic'` without a fabricated human actor. Shared draft state,
history and per-round checkpoints do not include private queue contents.
The existing full database backup should be handled as sensitive data.
Verify hosted uploads independently after deployment.
