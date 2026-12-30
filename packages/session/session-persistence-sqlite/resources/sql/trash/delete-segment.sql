-- Deletes one purged Segment.
-- Binds: segment_id.
DELETE FROM segments WHERE segment_id = ?;
