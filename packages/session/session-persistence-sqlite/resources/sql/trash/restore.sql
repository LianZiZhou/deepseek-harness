-- Returns one trashed Session whose purge has not started.
-- Binds: session_id.
DELETE FROM trashed_sessions WHERE session_id = ? AND purging = 0;
