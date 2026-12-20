-- Deletes the set-aside frames of one purged Segment.
-- Binds: segment_uuid.
DELETE FROM frames_set_aside WHERE segment_uuid = ?;
