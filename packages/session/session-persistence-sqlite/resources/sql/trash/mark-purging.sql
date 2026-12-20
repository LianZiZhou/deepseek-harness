-- Records that the purge of one trashed Session started.
-- Binds: session_id.
UPDATE trashed_sessions SET purging = 1 WHERE session_id = ?;
