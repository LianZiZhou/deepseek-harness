-- Lists the Segments of one Session's history that no other stored or trashed Session's history includes, children
-- before parents.
-- Binds: session_id.
SELECT p.member_id AS segment_id, g.segment_uuid
FROM sessions s JOIN segment_paths p ON p.segment_id = s.head_segment_id JOIN segments g ON g.segment_id = p.member_id
WHERE s.session_id = ?1 AND p.member_id NOT IN (
  SELECT m.member_id FROM sessions o JOIN segment_paths m ON m.segment_id = o.head_segment_id WHERE o.session_id != ?1)
ORDER BY p.member_id DESC;
