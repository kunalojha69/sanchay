import { db } from '../../db';
import { uploads, channels, bots, files } from '../../db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { TelegramClient, Api } from 'telegram';
// import { CustomFile } from 'telegram/client/uploads';
import { ClientPool } from '../../telegram/client_pool';
import { newBotSelector } from '../../telegram/bot_selector';
import { PostgresSession } from '../../telegram/session/postgres';
import { KVSession } from '../../telegram/session/kv';

const pool = new ClientPool();

export const uploadService = {
  async getUploadClient(userId: number) {
    // 1. Standard bot rotation extraction
    const userBots = await db.query.bots.findMany({
      where: eq(bots.userId, userId),
    });

    // If the user has bots, load balance the upload via the Bot Selector
    if (userBots.length > 0) {
      const tokens = userBots.map((b) => b.token);
      const selector = newBotSelector(true); // A round-robin or least-loaded strategy map
      const { token: selectedToken, index: botIndex } = await selector.next(
        'upload',
        userId,
        tokens,
      );

      const client = await pool.get(`bot_${selectedToken}`, async () => {
        const sessionStore = new KVSession(selectedToken);
        await sessionStore.loadData();
        // Using an empty StringSession initially, GramJS will auth via botToken
        const tgClient = new TelegramClient(
          sessionStore, // The KV Store logic will drop in here to cache this
          Number(process.env.TG_API_ID),
          process.env.TG_API_HASH!,
          {
            connectionRetries: 3,
            timeout: 60000,
            useWSS: false,
            maxConcurrentDownloads: 1,
            autoReconnect: true,
          },
        );
        await tgClient.connect();
        await tgClient.start({ botAuthToken: selectedToken });
        return tgClient;
      });

      return { client, isBot: true };
    }

    const sessionStore = new PostgresSession(userId);
    await sessionStore.loadData();
    const client = await pool.get(`user_${userId}`, async () => {
      const tgClient = new TelegramClient(
        sessionStore,
        Number(process.env.TG_API_ID),
        process.env.TG_API_HASH!,
        {
          connectionRetries: 3,
          timeout: 60000,
          useWSS: false,
          maxConcurrentDownloads: 1,
          autoReconnect: true,
        },
      );
      await tgClient.connect();
      return tgClient;
    });

    return { client, isBot: false };
  },

  async uploadChunk(
    userId: number,
    params: {
      uploadId: string;
      partNo: number;
      fileName: string;
      channelId?: number;
      buffer: Buffer;
      size: number;
    },
  ) {
    // 1. Resolve Upload Channel
    let resolvedChannelId = params.channelId;
    if (!resolvedChannelId) {
      const defaultChannel = await db.query.channels.findFirst({
        where: and(eq(channels.userId, userId), eq(channels.selected, true)),
      });
      resolvedChannelId = defaultChannel?.channelId;
      if (!resolvedChannelId) throw new Error('NO_CHANNEL_AVAILABLE');
    }

    // 2. Get the assigned client via Load Balancer
    const { client } = await this.getUploadClient(userId);

    // 3. Stage the file (GramJS natively splits buffers >512kb into `upload.saveBigFilePart` internally when workers > 1)
    // const customFile = new CustomFile(params.fileName, params.size, '', params.buffer);
    const fileToUpload = Buffer.from(params.buffer);

    // GramJS handles the parallel MTProto HTTP chunks here, replacing Go's `stager.StagePart`
    const message = await client.sendFile(resolvedChannelId, {
      file: fileToUpload,
      forceDocument: true,
      workers: parseInt(process.env.TG_UPLOAD_THREADS || '4', 10),
      attributes: [new Api.DocumentAttributeFilename({ fileName: params.fileName })], // Use multiple connections for speed
    });

    if (!message || !message.id) {
      throw new Error('Failed to upload chunk to Telegram');
    }

    // 4. Save metadata for post-processing chunk map
    const [uploadRecord] = await db
      .insert(uploads)
      .values({
        uploadId: params.uploadId,
        partId: message.id, // the chunk ID inside Telegram's cloud
        channelId: resolvedChannelId,
        partNo: params.partNo,
        size: params.size,
        name: params.fileName,
        userId: userId,
        encrypted: false, // You can integrate Node crypto AES here later matching Go's Hash stream
      })
      .returning();

    return uploadRecord;
  },

  async getUploadedPartsById(userId: number, uploadId: string) {
    // Only fetch active uploads under a standard 24h retention window
    const retentionThreshold = new Date();
    retentionThreshold.setHours(retentionThreshold.getHours() - 24);

    const parts = await db.query.uploads.findMany({
      where: (upload, { eq, and, gt }) =>
        and(
          eq(upload.uploadId, uploadId),
          eq(upload.userId, userId),
          gt(upload.createdAt, retentionThreshold.toISOString()),
        ),
      orderBy: (upload, { asc }) => [asc(upload.partNo)],
    });

    return parts.map((p) => ({
      partId: p.partId,
      channelId: Number(p.channelId),
      partNo: p.partNo,
      size: Number(p.size),
      encrypted: p.encrypted,
      salt: p.salt,
    }));
  },

  async deleteUpload(userId: number, uploadId: string) {
    await db.delete(uploads).where(and(eq(uploads.uploadId, uploadId), eq(uploads.userId, userId)));
    return { success: true };
  },

  async getUploadStats(userId: number, days: number = 7) {
    const daysAdjusted = days <= 0 ? 1 : days;

    // Determine bounds
    const startDay = new Date();
    startDay.setUTCHours(0, 0, 0, 0);
    startDay.setUTCDate(startDay.getUTCDate() - (daysAdjusted - 1));

    const endDay = new Date(startDay);
    endDay.setUTCDate(endDay.getUTCDate() + daysAdjusted);

    // Group sum using db select logic mapped to individual dates
    const historicFiles = await db
      .select({
        createdAt: files.createdAt,
        size: files.size,
      })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          eq(files.type, 'file'),
          sql`${files.createdAt} >= ${startDay.toISOString()}`,
          sql`${files.createdAt} < ${endDay.toISOString()}`,
        ),
      );

    // Bin all the sizes across standard UTC dates
    const totals: Record<string, number> = {};
    for (const stat of historicFiles) {
      if (!stat.createdAt || stat.size === null) continue;
      const d = new Date(stat.createdAt);
      d.setUTCHours(0, 0, 0, 0);
      const str = d.toISOString();
      totals[str] = (totals[str] || 0) + Number(stat.size);
    }

    // Remap continuous layout (filling zeroes) over requested days
    const result = [];
    for (let i = 0; i < daysAdjusted; i++) {
      const d = new Date(startDay);
      d.setUTCDate(d.getUTCDate() + i);
      const str = d.toISOString();
      result.push({
        uploadDate: str,
        totalUploaded: totals[str] || 0,
      });
    }

    return result;
  },
};
