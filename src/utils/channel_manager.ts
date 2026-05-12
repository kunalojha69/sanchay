import { eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, files } from '../db/schema';

export class ChannelManager {
  // Configurable limit, matching Teldrive's channel limits (e.g. 100k parts)
  private readonly CHANNEL_LIMIT = 100000;

  /**
   * Replicates Go's `ChannelLimitReached` which counts parts per channel,
   * NOT channels per user.
   */
  public async channelLimitReached(channelId: number): Promise<boolean> {
    const [result] = await db
      .select({
        totalParts: sql<number>`COALESCE(SUM(jsonb_array_length(${files.parts})), 0)::int`,
      })
      .from(files)
      .where(eq(files.channelId, channelId));

    return (result?.totalParts || 0) >= this.CHANNEL_LIMIT;
  }

  /**
   * Replicates Go's `CurrentChannel`
   */
  public async currentChannel(userId: number): Promise<number | null> {
    const [selected] = await db
      .select({ channelId: channels.channelId })
      .from(channels)
      .where(sql`${channels.userId} = ${userId} AND ${channels.selected} = true`)
      .limit(1);

    return selected?.channelId || null;
  }

  /**
   * Safely adds a new channel for a user using Postgres Advisory Locks
   * to strictly prevent race-condition limit bypassing.
   */
  public async createNewChannel(
    userId: number,
    channelId: number,
    channelName: string,
    setDefault: boolean,
  ) {
    // We wrap everything in a transaction.
    // The '_xact_' in the lock name means it is bound to this transaction.
    return await db.transaction(async (tx) => {
      console.log(`[ChannelManager] Attempting to acquire lock for User ${userId}...`);

      // 1. ACQUIRE ADVISORY LOCK
      // We use the userId as the unique 64-bit lock key for channel operations.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${userId})`);

      // 2. INSERT NEW CHANNEL
      const [newChannel] = await tx
        .insert(channels)
        .values({
          channelId,
          channelName,
          userId,
          selected: setDefault,
        })
        .returning();

      // 3. SET SELECTED (IF NEEDED)
      if (setDefault) {
        await tx
          .update(channels)
          .set({ selected: false })
          .where(sql`${channels.userId} = ${userId} AND ${channels.channelId} != ${channelId}`);
      }

      console.log(`[ChannelManager] Successfully linked Channel ${channelId} for User ${userId}.`);

      // 4. RETURN
      // The transaction commits here, and Postgres instantly releases the lock.
      return newChannel.channelId;
    });
  }

  /**
   * Remove a channel
   */
  public async removeChannel(userId: number, channelId: number) {
    const [deleted] = await db
      .delete(channels)
      .where(sql`${channels.userId} = ${userId} AND ${channels.channelId} = ${channelId}`)
      .returning();

    return deleted;
  }
}

export const channelManager = new ChannelManager();
