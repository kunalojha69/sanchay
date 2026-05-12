// test-db.ts
import postgres from 'postgres'; // or 'pg' if you are using the pg driver

// Load the exact same URL Drizzle is trying to use
const connectionString = process.env.DATABASE_URL || 'YOUR_URL_HERE';

console.log('Attempting to connect to:', connectionString);

const sql = postgres(connectionString);

async function testConnection() {
  try {
    const result = await sql`SELECT version()`;
    console.log('✅ SUCCESS! Connected to:', result[0].version);
  } catch (error) {
    console.error('❌ CONNECTION FAILED:');
    console.error(error); // This will print the EXACT reason it failed!
  } finally {
    process.exit(0);
  }
}

testConnection();
