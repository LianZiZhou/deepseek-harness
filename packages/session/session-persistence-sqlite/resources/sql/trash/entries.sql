-- Lists every trash entry with its stored header.
SELECT t.session_id, t.trashed_at, t.purging, s.header FROM trashed_sessions t JOIN sessions s USING (session_id)
ORDER BY t.session_id;
