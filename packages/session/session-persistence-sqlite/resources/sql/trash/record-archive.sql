-- Records a cold archive file the committing purge orphans.
-- Binds: archive.
INSERT OR IGNORE INTO archive_purges (archive) VALUES (?);
