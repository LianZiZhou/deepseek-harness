-- Forgets one cold archive file after its deletion.
-- Binds: archive.
DELETE FROM archive_purges WHERE archive = ?;
