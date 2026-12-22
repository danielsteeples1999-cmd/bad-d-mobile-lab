-- D1 database: bad-d-music-brain. Visual asset register + living lyric-to-image ranking index.
-- Songs are keyed by sha256(title)[:8] (Daniel's rule: no song names in repos); titles never stored here.
CREATE TABLE IF NOT EXISTS assets (
  asset_id   TEXT PRIMARY KEY,          -- Suno asset id (ast_...) or SC_* for Snake Country records
  local_key  TEXT UNIQUE,               -- e.g. v3_37
  description TEXT NOT NULL,
  source_tool TEXT NOT NULL,            -- 'suno-visuals'
  model      TEXT,                      -- 'image-1 (Fast)'
  generation_id TEXT,
  batch      TEXT,                      -- 'b1' | 'b2' | 'b3'
  created_on TEXT,
  width INTEGER, height INTEGER,
  rights_note TEXT NOT NULL,            -- licence/terms summary + date checked
  downloaded_via TEXT,                  -- 'suno visuals-download' (needed for commercial use)
  c2pa INTEGER NOT NULL DEFAULT 0,      -- 1 = file carries C2PA content credentials
  qa TEXT NOT NULL,                     -- 'OK' or the reason it was rejected
  status TEXT NOT NULL CHECK (status IN ('accepted','rejected','reference'))
);
CREATE TABLE IF NOT EXISTS asset_tags (
  asset_id TEXT NOT NULL REFERENCES assets(asset_id),
  kind TEXT NOT NULL CHECK (kind IN ('lit','mean','energy','world')),
  tag  TEXT NOT NULL,
  PRIMARY KEY (asset_id, kind, tag)
);
CREATE TABLE IF NOT EXISTS lyric_songs (  -- renamed from songs: the live database already has a different songs table
  song_key TEXT PRIMARY KEY,            -- sha256(lowercase title)[:8]
  file_hash TEXT,                       -- link to the builder's songs/mixes tables (their file-name hash); filled by the loader
  suno_song_id TEXT,
  world TEXT NOT NULL                   -- JSON array of mood worlds
);
CREATE TABLE IF NOT EXISTS lyric_lines (
  line_id TEXT PRIMARY KEY,             -- song_key + '-' + ordinal
  song_key TEXT NOT NULL REFERENCES lyric_songs(song_key),
  ordinal INTEGER NOT NULL,
  section TEXT NOT NULL,
  text TEXT NOT NULL,
  key_subject TEXT                      -- first literal tag = the line's main image
);
CREATE TABLE IF NOT EXISTS line_tags (
  line_id TEXT NOT NULL REFERENCES lyric_lines(line_id),
  kind TEXT NOT NULL CHECK (kind IN ('lit','mean')),
  tag TEXT NOT NULL,
  PRIMARY KEY (line_id, kind, tag)
);
CREATE TABLE IF NOT EXISTS rubric (
  version TEXT PRIMARY KEY, weights_json TEXT NOT NULL, notes TEXT, adopted_on TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS line_scores (   -- rebuilt in full after every new asset or line
  line_id TEXT NOT NULL REFERENCES lyric_lines(line_id),
  asset_id TEXT NOT NULL REFERENCES assets(asset_id),
  rubric_version TEXT NOT NULL REFERENCES rubric(version),
  score INTEGER NOT NULL, why TEXT, rank INTEGER NOT NULL,
  PRIMARY KEY (line_id, asset_id, rubric_version)
);
CREATE INDEX IF NOT EXISTS ix_scores_line_rank ON line_scores(line_id, rank);
CREATE VIEW IF NOT EXISTS v_line_status AS
  SELECT l.line_id, l.song_key, l.section, l.text, s.asset_id best_asset, s.score best_score,
         CASE WHEN s.score >= 6 THEN 'covered' WHEN s.score >= 4 THEN 'weak' ELSE 'gap' END status
  FROM lyric_lines l JOIN line_scores s ON s.line_id=l.line_id AND s.rank=1;
