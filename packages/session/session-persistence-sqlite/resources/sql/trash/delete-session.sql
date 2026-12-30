-- Deletes one purged Session row.
-- Binds: session_id.
DELETE FROM sessions WHERE session_id = ?;
