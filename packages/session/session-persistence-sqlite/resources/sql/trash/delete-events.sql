-- Deletes the events of one purged Segment.
-- Binds: segment_id.
DELETE FROM events WHERE segment_id = ?;
