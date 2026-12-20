-- Adds the Session trash, the purge bookkeeping tables, and delete triggers that admit only Segments a purge lists,
-- without rewriting event, Segment, or Session rows.
CREATE TABLE segment_purges (
  segment_id INTEGER PRIMARY KEY
) STRICT;

DROP TRIGGER paths_no_delete;

CREATE TRIGGER paths_no_delete BEFORE DELETE ON segment_paths
WHEN NOT EXISTS (SELECT 1 FROM segment_purges WHERE segment_id = OLD.segment_id)
BEGIN SELECT RAISE(ABORT, 'segment ancestry is immutable'); END;

DROP TRIGGER events_no_delete;

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
WHEN NOT EXISTS (SELECT 1 FROM segment_purges WHERE segment_id = OLD.segment_id)
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE trashed_sessions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
  trashed_at INTEGER NOT NULL CHECK(trashed_at >= 0),
  purging INTEGER NOT NULL DEFAULT 0 CHECK(purging IN (0, 1))
) STRICT, WITHOUT ROWID;

CREATE TABLE archive_purges (
  archive TEXT PRIMARY KEY
) STRICT, WITHOUT ROWID;
