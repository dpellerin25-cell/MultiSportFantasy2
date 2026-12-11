# Fantrax draft ranking update — December 10, 2026

The five supplied CSV exports contain 17,202 players: NFL 1,380, MLB 9,935,
NBA 1,288, EPL 719 and PGA 3,880. All IDs are unique within their sport and
all FPts values are numeric. Source bytes and SHA-256 hashes are retained.
Season labels were supplied by the commissioner/screenshots, not embedded in CSVs:

| Sport | View |
|---|---|
| MLB | Projected – Season, 2027 league |
| PGA | 2026 – YTD |
| NFL | 2026–27 Reg Season – YTD |
| NBA | 2026–27 Reg Season – YTD |
| EPL | 2026–27 – YTD |

Each sport ranks descending by FPts. Ties share competition ranks (1,2,2,4),
then sort alphabetically and by player ID. Zero and negative points are retained.
All sports view uses sport rank, sport, name and ID, not cross-sport point totals.
Prospects remain alphabetical, are excluded from ordinary sport tabs, and have no
numeric rank. Names, positions, teams, availability and selection controls remain
unchanged. The API does not expose the stored fantasy points.

Matching uses the frozen draft pool's Fantrax provider, league ID and player ID.
It does not guess names or mix dynasty rankings into a Fantrax-ranked draft.
Unmatched players appear unranked; initial activation refuses any unmatched players.
Later pool refreshes should be reviewed for newly unmatched IDs.

## 1. Transfer and test in Codespaces

Transfer these changes using the normal reviewed Git workflow. Do not overwrite
the previously applied September ranking migration. From the repository root:

```bash
node supabase/tests/fantrax-rankings.test.mjs
node supabase/tests/rankings.test.mjs
node supabase/tests/startup-prospects.test.mjs
node supabase/rankings/build-fantrax-migration.mjs --check
(cd web && npm run build)
```

The local production build could not download Google Fonts; rerun it in Codespaces.
No new dependencies are required. The new test is included in the database suite.

## 2. Install the new ranking version

```bash
npx supabase link --project-ref tgvuntuhdqucazpoxrrg
npx supabase db push --linked --dry-run
```

Expect `202612100001_fantrax_draft_rankings.sql`. Review other pending migrations
before proceeding. Then:

```bash
npx supabase db push --linked
```

This installs the private data and compatible available-player RPC, preserving
old rankings for every draft until explicitly activated. It does not change
the pool, owner order, picks, timer, prospects, rosters, scores or standings.

## 3. Preview activation for the real startup draft

The refreshed 17,202-player pool should already be attached to the startup draft.
Configure DRAFT_TEST_DATABASE_URL privately in the current terminal, then:

```bash
export DRAFT_TEST_CONFIRM=tgvuntuhdqucazpoxrrg
export NODE_EXTRA_CA_CERTS="$HOME/.config/multisport-draft/supabase-ca.crt"
node supabase/tests/update-draft-rankings.mjs --preview \
  9a7fe493-18e6-4283-90dd-71ca4639a2de
```

Expect `can_apply: true`, no unmatched players, the five counts above, 89
alphabetical prospects, 80 rounds, 11 participants and 60 seconds. The preview
is read-only. Investigate unmatched players before activation.

## 4. Apply the reviewed hash

Replace APPROVAL_HASH with the hash from the successful preview:

```bash
node supabase/tests/update-draft-rankings.mjs --apply \
  9a7fe493-18e6-4283-90dd-71ca4639a2de APPROVAL_HASH
```

This locks the draft, checks its current preview, binds this ranking version,
increments revision and records an administrator audit event in one transaction.
Started drafts and existing pick slots are rejected. Exact retries return the
receipt without duplicate changes, including after an uncertain connection loss.
Old ranking data remains intact. Other drafts keep their previous ranking system.

## 5. Deploy and verify the website

Deploy the website change through the usual reviewed Git/Vercel process so the
ranking description reflects Fantrax rather than dynasty/earnings ranks. Reload
the draft page from its first player page. Expected first players:
NFL Jahmyr Gibbs; MLB Pete Crow-Armstrong; NBA Victor Wembanyama;
EPL Florian Wirtz; PGA Scottie Scheffler.

Check alphabetical prospects, filters, pagination and unchanged player details.
No FPts column or value should appear. Do not start the real draft for testing.

## Test coverage and limits

Offline tests load all migrations, verify all CSV points and competition ranks,
legacy rankings, preview/approval, rollback on audit failure, idempotent retries,
unchanged pool/settings, ID matching, sport ordering, pagination, position filters,
prospect separation and private-table/member-only permissions. Existing ranking
and prospect regressions also pass. Hosted activation and independent-session
contention require Codespaces/hosted validation; no hosted service was contacted.
