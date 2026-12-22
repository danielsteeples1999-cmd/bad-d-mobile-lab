# BAD-D data store on Cloudflare D1 (prepared by the verifier, 22 Dec; built and deployed by the main builder)

Daniel, 22 Dec: "get it ready for the main builder to keep it safer". Nothing here has been deployed. It was tested on a
local SQLite copy (D1 runs SQLite) with the real data. Two existing, empty D1 databases in Daniel's account are the targets:

| D1 database (already exists) | What goes in it | Why |
|---|---|---|
| `bad-d-decisions` | A read-only analysis **copy** of the app's decision log (ArtifactData collection `decisions`) | The artifact store can no longer sort or filter the log; the daily check downloads everything each time. Here one SQL query answers "every mix that ran under 80 % of its plan". |
| `bad-d-music-brain` | The visual asset register (images, rights, QA) and the living lyric-to-image ranking index | So VIDEO MODE and future tools can ask "best images for this lyric line" with an answer that is re-scored whenever images or songs are added. Notion's Music Video Brain stays the human-readable record. |

## 22 Dec fixes after the builder's review (commit after 43e7f04)
- The two databases were NOT empty (the old Cloudflare connector reported 0 tables; the builder has live data in both). Load only after checking the live layout.
- `songs` renamed to `lyric_songs`, with a `file_hash` column to link to the builder's songs/mixes tables. Tested against a pre-existing `songs` table with other columns: loads cleanly, no foreign-key problems.
- `build_decisions_sql.py` now hashes every song file name ("h:" + sha256[:8]) under name keys AND any value naming an audio file, anywhere in data/ctx (e.g. set track lists). Tested on 1,915 documents / 5,656 rows: 0 audio names left; queries still work.
- The builder's points stand: the live `mixes` table may make the raw copy unnecessary; one full load is ~58k of 100k daily writes; everything waits for Daniel's billing YES. Lyrics stay with the verifier.

## Files
- `decisions/migrations/0001_decisions_copy.sql`: tables `log_docs`, `log_rows`; views `v_sessions`, `v_transitions`, `v_loudness`.
- `brain/migrations/0001_music_brain.sql`: tables `assets`, `asset_tags`, `songs`, `lyric_lines`, `line_tags`, `rubric`, `line_scores`; view `v_line_status`.
- `scripts/build_decisions_sql.py <out.sql> <dir-of-ArtifactData-json>...`: turns saved `decisions` documents into idempotent SQL.
- `scripts/build_brain_sql.py <out.sql> <visualset-dir>`: builds the brain SQL from the verifier's visual-set files.
- `seed/brain_assets_seed.sql`: 42 accepted images + 4 Snake Country references, their tags, and rubric v2.
  **Not in the repo:** the lyric lines and scores (`brain_lines_private.sql`, 45 lines from 6 songs). The verifier holds them
  privately; they contain Daniel's lyrics. Song titles are never stored, only `sha256(title)[:8]`.

## Load order (wrangler, from this folder; use the existing database names)
1. `npx wrangler d1 migrations apply bad-d-decisions --remote` (with `migrations_dir` = `decisions/migrations`), and the same for
   `bad-d-music-brain` with `brain/migrations`.
2. Export the full log from the artifact (ArtifactData `list` or `query` with `out_dir`, paged with the cursor), then
   `python3 -I scripts/build_decisions_sql.py decisions_import.sql <dir>` and
   `npx wrangler d1 execute bad-d-decisions --remote --file decisions_import.sql`.
3. `npx wrangler d1 execute bad-d-music-brain --remote --file seed/brain_assets_seed.sql`, then the private lines file.

## Safety rules (the reason this goes through the builder)
1. **Private only.** No public Worker route reads or writes these databases. Any Worker uses a D1 **binding**, never a public
   endpoint without auth. No CORS-open endpoints.
2. **No secret in the app.** No Cloudflare token in any HTML copy, customer or test. The app keeps logging to its artifact as
   today; this is a copy, filled from the builder's or verifier's side.
3. **Least privilege.** A token scoped to D1 edit on these two databases only, stored as a secret (wrangler secret or the
   environment's credential store), never committed.
4. **Copy, never move.** Import never deletes artifact rows (Daniel's rule: no deleting log rows without his yes).
5. **Backups.** D1 Time Travel can restore a database to a past point. Before any schema change, also export
   (`wrangler d1 export`).
6. **Privacy.** Song titles are hashed; lyrics stay out of git; no other artists' lyrics or media; no personal data beyond
   what the app already logs.
7. **Cost.** Free-plan limits are ample (5 GB storage, 5M rows read/day, 100k writes/day). The full current log is about 4,600
   rows, roughly 3.7 MB of SQL. Batch large imports (`--file` in chunks of about 10k statements) to stay under write limits.

## Verification done (verifier, local SQLite 3, real data)
- The decisions copy holds 1,690 documents and 4,563 rows from 5 sessions (only what the verifier had downloaded: 15–21 Dec).
  A second run of the same import gives identical counts (idempotent). `PRAGMA foreign_key_check` is empty.
- Brain: 46 assets and 135 top-3 scores; a second run gives the same counts. All 45 indexed lines have status "covered".
- Query proof: `v_transitions` finds 4 mixes that ran under 80 % of plan in the 20 Dec set (20→2.2 s, 20→13.1 s,
  19.8→12.7 s, 3.9→3.0 s). Preparation rate is 0.982 on 74/74 rows. Worst loudness peak 0.94, 0 clipped.

## Must-pass checks after deploying
- Remote row counts equal the source counts; re-running the import changes nothing.
- `SELECT * FROM v_transitions LIMIT 5` and `SELECT status, COUNT(*) FROM v_line_status GROUP BY 1` return rows.
- An unauthenticated request to any Worker route cannot read either database.
