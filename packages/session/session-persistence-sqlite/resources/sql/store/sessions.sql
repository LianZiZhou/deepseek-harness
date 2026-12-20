-- Lists every Session with its head Segment, event count, and whether it is in the trash, ordered by identity, without
-- reading event payloads.
SELECT session_id, header, head_segment_id, head_segment_uuid, inherited_count, base_seq, event_count,
  session_id IN (SELECT session_id FROM trashed_sessions) AS trashed
FROM session_heads ORDER BY session_id;
