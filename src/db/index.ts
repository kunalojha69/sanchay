import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import * as relations from './relations';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is missing in .env file');
}

// Create Postgress client
const client = postgres(connectionString, { prepare: false });

// Export Drizzle instance
export const db = drizzle(client, { schema: { ...schema, ...relations } });
