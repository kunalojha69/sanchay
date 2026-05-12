import {
  pgSchema,
  bigint,
  text,
  boolean,
  timestamp,
  foreignKey,
  index,
  uniqueIndex,
  jsonb,
  uuid,
  bigserial,
  primaryKey,
  integer,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

import { customType } from 'drizzle-orm/pg-core';

export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType() {
    return 'bytea';
  },
});

export interface Part {
  id: number;
  salt?: string;
}

export const sanchay = pgSchema('sanchay');

export const users = sanchay.table('users', {
  userId: bigint('user_id', { mode: 'number' }).primaryKey().notNull(),
  name: text(),
  userName: text('user_name').notNull(),
  isPremium: boolean('is_premium').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
});

export const channels = sanchay.table(
  'channels',
  {
    channelId: bigint('channel_id', { mode: 'number' }).primaryKey().notNull(),
    channelName: text('channel_name').notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    selected: boolean().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.userId],
      name: 'channels_user_id_fkey',
    }),
  ],
);

export const files = sanchay.table(
  'files',
  {
    name: text('name').notNull(),
    type: text().notNull(),
    mimeType: text('mime_type').notNull(),
    size: bigint({ mode: 'number' }),
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    status: text().default('active'),
    channelId: bigint('channel_id', { mode: 'number' }),
    parts: jsonb().$type<Part[]>(),
    createdAt: timestamp('created_at', { mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    encrypted: boolean().default(false).notNull(),
    category: text(),
    id: uuid()
      .default(sql`uuidv7()`)
      .primaryKey()
      .notNull(),
    parentId: uuid('parent_id'),
    hash: text(),
  },
  (table) => [
    index('idx_files_browsing').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.parentId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.updatedAt.desc().nullsFirst(),
      table.id.asc().nullsLast(),
    ),
    index('idx_files_category').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.category.asc().nullsLast(),
    ),
    index('idx_files_category_type_user_id').using(
      'btree',
      table.category.asc().nullsLast(),
      table.type.asc().nullsLast(),
      table.userId.asc().nullsLast(),
    ),
    index('idx_files_channel_id').using('btree', table.channelId.asc().nullsLast()),
    index('idx_files_created_at').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.createdAt.desc().nullsFirst(),
    ),
    index('idx_files_id_browsing').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.parentId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.id.desc().nullsFirst(),
      table.name.asc().nullsLast(),
      table.size.asc().nullsLast(),
      table.mimeType.asc().nullsLast(),
      table.type.asc().nullsLast(),
    ),
    index('idx_files_name').using('btree', table.name.asc().nullsLast()),
    index('idx_files_name_regex_search').using(
      'pgroonga',
      table.name.asc().nullsLast().op('pgroonga_text_regexp_ops_v2'),
    ),
    index('idx_files_name_search')
      .using('pgroonga', sql`sanchay.clean_name(name)`)
      .with({ tokenizer: "'TokenNgram'" }),
    index('idx_files_name_user_id_status').using(
      'btree',
      table.name.asc().nullsLast(),
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    index('idx_files_parent_id').using('btree', table.parentId.asc().nullsLast()),
    index('idx_files_parent_name_lookup').using(
      'btree',
      table.parentId.asc().nullsLast(),
      table.name.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    index('idx_files_size').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.size.desc().nullsFirst(),
    ),
    index('idx_files_status').using('btree', table.status.asc().nullsLast()),
    index('idx_files_type').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.type.asc().nullsLast(),
    ),
    index('idx_files_updated_at').using('btree', table.updatedAt.asc().nullsLast()),
    index('idx_files_updated_at_user_id_status').using(
      'btree',
      table.updatedAt.desc().nullsFirst(),
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    index('idx_files_user_active')
      .using('btree', table.userId.asc().nullsLast())
      .where(sql`(status = 'active'::text)`),
    index('idx_files_user_channel_type_id').using(
      'btree',
      table.userId.asc().nullsLast(),
      table.channelId.asc().nullsLast(),
      table.type.asc().nullsLast(),
      table.id.asc().nullsLast(),
    ),
    index('idx_files_user_id').using('btree', table.userId.asc().nullsLast()),
    uniqueIndex('unique_file_idx')
      .using(
        'btree',
        sql`name`,
        sql`COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`user_id`,
      )
      .where(sql`(status = 'active'::text)`),
  ],
);

export const fileShares = sanchay.table(
  'file_shares',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    fileId: uuid('file_id').notNull(),
    password: text(),
    expiresAt: timestamp('expires_at', { mode: 'string' }),
    createdAt: timestamp('created_at', { mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    updatedAt: timestamp('updated_at', { mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx_file_shares_file_id').using('btree', table.fileId.asc().nullsLast()),
    foreignKey({
      columns: [table.fileId],
      foreignColumns: [files.id],
      name: 'fk_file',
    }).onDelete('cascade'),
  ],
);

export const events = sanchay.table(
  'events',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    type: text().notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    source: jsonb(),
    createdAt: timestamp('created_at', { mode: 'string' })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [index('idx_events_created_at').using('btree', table.createdAt.desc().nullsFirst())],
);

export const kv = sanchay.table('kv', {
  key: text().primaryKey().notNull(),
  value: bytea('value').notNull(),
  createdAt: timestamp('created_at', { mode: 'string' })
    .default(sql`timezone('utc'::text, now())`)
    .notNull(),
});

export const cronJobLocks = sanchay.table(
  'cron_job_locks',
  {
    id: bigserial({ mode: 'bigint' }).primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }),
    jobName: text('job_name'),
    jobIdentifier: text('job_identifier'),
    worker: text().notNull(),
    status: text().notNull(),
  },
  (table) => [
    uniqueIndex('idx_name').using(
      'btree',
      table.jobName.asc().nullsLast(),
      table.jobIdentifier.asc().nullsLast(),
    ),
  ],
);

export const bots = sanchay.table(
  'bots',
  {
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    token: text().notNull(),
    botId: bigint('bot_id', { mode: 'number' }).notNull(),
    botUserName: text('bot_user_name').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.userId],
      name: 'bots_user_id_fkey',
    }),
    primaryKey({ columns: [table.userId, table.token], name: 'bots_pkey' }),
  ],
);

export const sessions = sanchay.table(
  'sessions',
  {
    id: uuid('id').primaryKey().notNull(),
    userId: bigint('user_id', { mode: 'number' }).unique().notNull(),
    session: text('session').unique().notNull(),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    createdAt: timestamp('created_at', { mode: 'string' }).default(
      sql`timezone('utc'::text, now())`,
    ),
    sessionDate: integer('session_date'),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.userId],
      name: 'sessions_user_id_fkey',
    }),
  ],
);

export const uploads = sanchay.table(
  'uploads',
  {
    uploadId: text('upload_id').notNull(),
    name: text().notNull(),
    userId: bigint('user_id', { mode: 'number' }),
    partNo: integer('part_no').notNull(),
    partId: integer('part_id').notNull(),
    channelId: bigint('channel_id', { mode: 'number' }).notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { mode: 'string' }).default(
      sql`timezone('utc'::text, now())`,
    ),
    encrypted: boolean().default(false).notNull(),
    salt: text(),
    blockHashes: bytea('block_hashes'),
  },
  (table) => [
    primaryKey({ columns: [table.partId, table.channelId], name: 'uploads_pkey' }),
    check('part_id_greater_than_zero', sql`part_id > 0`),
  ],
);
