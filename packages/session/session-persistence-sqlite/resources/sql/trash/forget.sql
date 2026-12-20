-- Deletes one purged Session's trash entry.
-- Binds: session_id.
DELETE FROM trashed_sessions WHERE session_id = ?;
