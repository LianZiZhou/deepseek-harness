-- Deletes one purged Segment's cold archive locator and returns the archive name.
-- Binds: segment_id.
DELETE FROM cold_segments WHERE segment_id = ? RETURNING archive;
