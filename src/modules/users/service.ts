import { db } from '../../db';
import { channels, bots } from '../../db/schema';
import { and, eq } from 'drizzle-orm';
import { TelegramClient, Api } from 'telegram';
import { PostgresSession } from '../../telegram/session/postgres';
import { KVSession } from '../../telegram/session/kv';

export const userService = {
  // --- CHANNELS ---

  async listChannels(userId: number) {
    return await db.query.channels.findMany({
      where: eq(channels.userId, userId),
    });
  },

  async createChannel(userId: number, channelName: string) {
    // 1. Fetch User's Postgres Store
    const sessionStore = new PostgresSession(userId);
    await sessionStore.loadData();
    const client = new TelegramClient(
      sessionStore,
      Number(process.env.TG_API_ID),
      process.env.TG_API_HASH!,
      { connectionRetries: 1 },
    );
    await client.connect();

    try {
      // 2. Create the Telegram Channel via Protocol
      const result = (await client.invoke(
        new Api.channels.CreateChannel({
          title: channelName,
          about: 'Teldrive Virtual Storage',
          broadcast: true, // Requires it to be an announcement channel
        }),
      )) as any;

      // Extract the created channel structure
      const chat = result.chats?.find((c: any) => c.title === channelName);
      if (!chat) throw new Error('Failed to extract created channel data from Telegram');

      let rawIdStr = chat.id.toString();
      rawIdStr = `-100${rawIdStr}`;

      // 3. Mark the channel down in Drizzle
      const [newChannel] = await db
        .insert(channels)
        .values({
          channelId: Number(rawIdStr),
          channelName,
          userId,
        })
        .returning();

      return newChannel;
    } finally {
      await client.disconnect();
      await client.destroy();
    }
  },

  async updateChannel(userId: number, channelId: number) {
    await db.transaction(async (tx) => {
      await tx
        .update(channels)
        .set({ selected: false })
        .where(and(eq(channels.userId, userId), eq(channels.selected, true)));

      console.log(`Updating default channel to ${channelId}`);
      const [updateChannel] = await tx
        .update(channels)
        .set({ selected: true })
        .where(and(eq(channels.userId, userId), eq(channels.channelId, channelId)))
        .returning();

      if (!updateChannel) {
        throw new Error('CHANNEL_NOT_FOUND');
      }

      return updateChannel;
    });
  },

  // --- BOTS ---

  async addBots(userId: number, botTokens: string[]) {
    const userSession = new PostgresSession(userId);
    await userSession.loadData();
    const userClient = new TelegramClient(
      userSession,
      Number(process.env.TG_API_ID),
      process.env.TG_API_HASH!,
      { connectionRetries: 1 },
    );
    await userClient.connect();

    try {
      const userChannels = await db.query.channels.findMany({
        where: eq(channels.userId, userId),
      });

      for (const token of botTokens) {
        // 1. Fast-auth the bot to check validity and acquire its Username using SQLite Cache
        const botSession = new KVSession(token);
        await botSession.loadData();
        const botClient = new TelegramClient(
          botSession,
          Number(process.env.TG_API_ID),
          process.env.TG_API_HASH!,
          { connectionRetries: 1 },
        );
        await botClient.connect();
        await botClient.start({ botAuthToken: token });

        const me = (await botClient.getMe()) as Api.User;
        const botUserName = me.username!;

        await db
          .insert(bots)
          .values({
            userId,
            token,
            botId: Number(me.id),
            botUserName,
          })
          .onConflictDoNothing(); // Ignore duplicates

        await botClient.disconnect();
        await botClient.destroy();

        // 2. Add the verified Bot to all tracking Channels as an Admin
        for (const channelRec of userChannels) {
          try {
            // Because GramJS caches resolving entities, fetch them explicitly
            const channelInput = await userClient.getInputEntity(channelRec.channelId);
            const botInput = await userClient.getInputEntity(botUserName);

            await userClient.invoke(
              new Api.channels.EditAdmin({
                channel: channelInput,
                userId: botInput,
                adminRights: new Api.ChatAdminRights({
                  changeInfo: true,
                  postMessages: true,
                  editMessages: true,
                  deleteMessages: true,
                  banUsers: true,
                  inviteUsers: true,
                  pinMessages: true,
                  manageCall: true,
                  other: true,
                }),
                rank: 'Teldrive Uploader',
              }),
            );
          } catch (err: any) {
            console.warn(
              `Failed to add bot ${botUserName} to channel ${channelRec.channelId}:`,
              err.message,
            );
          }
        }
      }
    } finally {
      await userClient.disconnect();
      await userClient.destroy();
    }
  },

  async me(userId: number) {
    // 1. Fetch User's Postgres Store
    const sessionStore = new PostgresSession(userId);
    await sessionStore.loadData();
    const client = new TelegramClient(
      sessionStore,
      Number(process.env.TG_API_ID),
      process.env.TG_API_HASH!,
      { connectionRetries: 1 },
    );
    await client.connect();

    try {
      // 2. Fetch the user's data
      const user = (await client.getMe()) as Api.User;

      // 3. Download the profile photo buffer
      const photoBuffer = await client.downloadProfilePhoto(user.id);

      // 4. Convert to base64 for easy consumption on the frontend (if it exists)
      let profilePicBase64 = null;
      if (photoBuffer && photoBuffer.length > 0) {
        profilePicBase64 = `data:image/jpeg;base64,${photoBuffer.toString('base64')}`;
      }

      // Return structured user data
      return {
        id: Number(user.id),
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        phone: user.phone,
        premium: user.premium,
        profilePic: profilePicBase64,
      };
    } catch (error: any) {
      console.error('Failed to get user profile', error.message);
      throw error;
    } finally {
      await client.disconnect();
      await client.destroy();
    }
  },
};
