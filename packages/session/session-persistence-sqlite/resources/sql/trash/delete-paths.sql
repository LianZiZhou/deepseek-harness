-- Deletes the ancestry rows of one purged Segment.
-- Binds: segment_id.
DELETE FROM segment_paths WHERE segment_id = ?;
