/**
 * Schema version 3 to 4: adds the Session trash, purge bookkeeping, and the
 * delete triggers that admit only Segments a running purge lists, without
 * rewriting event, Segment, or Session rows. @module
 */
import type { DatabaseSync } from 'node:sqlite'
import type { Migration } from './types.ts'

const V3_TABLES = ['events', 'segment_paths', 'segments', 'sessions', 'cold_segments']

/** Upgrades a version 3 database to version 4 in place. */
export const trash: Migration = {
  from: 3,
  to: 4,
  apply(db: DatabaseSync, { sql }): void {
    const present = new Set(db.prepare(sql.text('upgrade/3-to-4/table-names')).all().map(row => row.name))
    if (!V3_TABLES.every(name => present.has(name))) {
      throw new Error('schema version 3 is stored without the cold-storage tables')
    }
    db.exec(sql.text('upgrade/3-to-4/add-trash'))
  },
}
