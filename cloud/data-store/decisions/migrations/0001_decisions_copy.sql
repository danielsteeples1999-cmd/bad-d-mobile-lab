-- D1 database: bad-d-decisions. Read-only analysis COPY of the app's decision log (ArtifactData "decisions").
-- The app keeps writing to its own log; nothing here feeds back into the app.
CREATE TABLE IF NOT EXISTS log_docs (
  doc_id     TEXT PRIMARY KEY,          -- ArtifactData document id, e.g. mxvgyuoj-d8q9-0001
  session_id TEXT NOT NULL,
  build      TEXT,
  seq        INTEGER,
  sent_at    TEXT NOT NULL,             -- ISO time the app sent the batch
  row_count  INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS log_rows (
  doc_id   TEXT NOT NULL REFERENCES log_docs(doc_id),
  idx      INTEGER NOT NULL,            -- position inside the document
  session_id TEXT NOT NULL,
  build    TEXT,
  t        INTEGER,                     -- app timestamp, ms since epoch
  kind     TEXT,                        -- app / tap / ...
  type     TEXT,                        -- decision type, e.g. transition_complete
  data_json TEXT,                       -- row.data as JSON text
  ctx_json  TEXT,                       -- row.ctx as JSON text (deck state)
  extra_json TEXT,                      -- any other top-level fields
  PRIMARY KEY (doc_id, idx)
);
CREATE INDEX IF NOT EXISTS ix_rows_type_t    ON log_rows(type, t);
CREATE INDEX IF NOT EXISTS ix_rows_session_t ON log_rows(session_id, t);
CREATE INDEX IF NOT EXISTS ix_rows_build     ON log_rows(build);
CREATE INDEX IF NOT EXISTS ix_docs_sent      ON log_docs(sent_at);
CREATE VIEW IF NOT EXISTS v_sessions AS
  SELECT session_id, build, MIN(sent_at) first_sent, MAX(sent_at) last_sent, COUNT(*) docs, SUM(row_count) rows
  FROM log_docs GROUP BY session_id, build;
CREATE VIEW IF NOT EXISTS v_transitions AS
  SELECT s.session_id, s.build, s.t,
         json_extract(s.data_json,'$.transitionId') tid,
         json_extract(s.data_json,'$.technique') technique,
         json_extract(s.data_json,'$.plannedDuration') planned_s,
         json_extract(c.data_json,'$.engineElapsedSec') ran_s,
         json_extract(s.data_json,'$.bpmMatch') bpm_match,
         json_extract(s.data_json,'$.rateShiftPct') rate_shift_pct,
         json_extract(s.data_json,'$.synced') synced
  FROM log_rows s LEFT JOIN log_rows c
    ON c.type='transition_complete' AND json_extract(c.data_json,'$.transitionId')=json_extract(s.data_json,'$.transitionId')
  WHERE s.type='transition_start';
CREATE VIEW IF NOT EXISTS v_loudness AS
  SELECT session_id, build, t, json_extract(data_json,'$.samplePeak') peak,
         json_extract(data_json,'$.clippedFraction') clipped, json_extract(data_json,'$.lufsEstimate') lufs
  FROM log_rows WHERE type='song_loudness';
