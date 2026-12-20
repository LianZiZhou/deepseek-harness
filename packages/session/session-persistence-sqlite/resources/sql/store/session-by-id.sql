-- Reads one Session outside the trash with its head Segment and event count.
-- Binds: session_id.
SELECT session_id, header, head_segment_id, head_segment_uuid, inherited_count, base_seq, event_count
FROM session_heads WHERE session_id = ?1
  AND NOT EXISTS (SELECT 1 FROM trashed_sessions WHERE session_id = ?1);
