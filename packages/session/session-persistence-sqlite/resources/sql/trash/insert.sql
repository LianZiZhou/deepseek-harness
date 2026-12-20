-- Moves one Session to the trash.
-- Binds: session_id, trashed_at.
INSERT INTO trashed_sessions (session_id, trashed_at) VALUES (?, ?);
