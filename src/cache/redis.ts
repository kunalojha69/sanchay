import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  throw new Error('REDIS_URL is missing in .env file');
}

export const redisClient = new Redis(redisUrl, {
  maxRetriesPerRequest: null, // Required by BullMQ
});

redisClient.on('error', (err) => {
  console.error('[ioredis] Caught background error:', err);
});
