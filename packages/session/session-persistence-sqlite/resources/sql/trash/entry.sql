-- Reads one trash entry.
-- Binds: session_id.
SELECT session_id, trashed_at, purging FROM trashed_sessions WHERE session_id = ?;
