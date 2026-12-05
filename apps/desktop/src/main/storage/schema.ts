/**
 * The SQLite index (D-019). It's only an index: every row can be rebuilt from the
 * project folders' manifests. API keys never go here.
 */
import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  folder: text('folder').notNull(),
  sourceHash: text('source_hash').notNull(),
  sourceKind: text('source_kind').notNull(),
  language: text('language').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  durationSec: real('duration_sec'),
  thumbnail: text('thumbnail'),
  status: text('status').notNull(),
  stage: text('stage'),
  progress: real('progress'),
  errorCode: text('error_code'),
  clipCount: integer('clip_count').notNull().default(0),
})

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})
