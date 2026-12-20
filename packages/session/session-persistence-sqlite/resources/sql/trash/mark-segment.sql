-- Admits deletes of one Segment's rows for the running purge.
-- Binds: segment_id.
INSERT INTO segment_purges (segment_id) VALUES (?);
