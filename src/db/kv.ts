import { Database } from 'bun:sqlite';

export const kvDb = new Database('tgstorage.sqlite', { create: true });

kvDb.run(`
    CREATE TABLE IF NOT EXISTS session_kv (
        key TEXT PRIMARY KEY,
        value BLOB NOT NULL
    )
`);
