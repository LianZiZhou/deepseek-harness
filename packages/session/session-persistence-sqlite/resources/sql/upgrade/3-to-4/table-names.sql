-- Every table of a database, to check that version 3 holds the cold-storage tables before upgrading.
SELECT name FROM sqlite_schema WHERE type = 'table';
