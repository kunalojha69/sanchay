import { eq, and, isNull } from 'drizzle-orm';
import { db } from '../../db';
import { sessions, users, files } from '../../db/schema';
import { randomBytes, createHash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { redisClient } from '../../cache/redis';

export type AuthState =
  | 'created'
  | 'qr_pending'
  | 'code_sent'
  | 'password_required'
  | 'authenticated'
  | 'failed'
  | 'expired';

export interface AuthAttemptSessionData {
  name: string;
  userName: string;
  userId: number;
  isPremium: boolean;
  session: string;
}

export interface AuthAttemptData {
  id: string;
  authType: 'phone' | 'qr';
  state: AuthState;
  phoneNo?: string;
  phoneCodeHash?: string;
  tempSession?: string;
  session?: AuthAttemptSessionData;
}

export const authService = {
  // Helper to standardise hashing matching Go's implementation
  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  },

  async login(
    payload: {
      session: string;
      userId: number;
      name: string;
      userName: string;
      isPremium: boolean;
    },
    allowedUsers: string[],
  ) {
    // 1. Check Allowlist
    if (allowedUsers.length > 0 && !allowedUsers.includes(payload.userName)) {
      throw new Error('USER_NOT_ALLOWED');
    }

    // 2. Fetch Authorizations from Telegram
    try {
      const client = new TelegramClient(
        new StringSession(payload.session),
        Number(process.env.TG_API_ID),
        process.env.TG_API_HASH!,
        { connectionRetries: 1 },
      );
      await client.connect();
      const auths = await client.invoke(new Api.account.GetAuthorizations());
      const currentAuth = auths.authorizations.find((a) => a.current);
      await client.disconnect();
      await client.destroy();
    } catch (err) {
      console.warn('[AuthService] Failed to get explicit TG authorizations', err);
    }

    // 3. Generate Secure Tokens
    const sessionId = uuidv4();
    const refreshToken = randomBytes(32).toString('base64url');
    const refreshTokenHash = this.hashToken(refreshToken);

    // 4. Upsert User
    // (Assuming payload.userId maps to the telegramId column in our schema)
    const existingUser = await db.query.users.findFirst({
      where: eq(users.userId, payload.userId),
    });

    let internalUserId = existingUser?.userId;

    if (!existingUser) {
      const [newUser] = await db
        .insert(users)
        .values({
          userId: payload.userId,
          name: payload.name,
          userName: payload.userName,
          isPremium: payload.isPremium,
        })
        .returning();
      internalUserId = newUser?.userId;
    }

    if (!internalUserId) throw new Error('Failed to resolve User ID');

    // 5. Ensure "root" folder exists
    const existingRoot = await db.query.files.findFirst({
      where: and(eq(files.userId, internalUserId), eq(files.name, 'root'), isNull(files.parentId)),
    });

    if (!existingRoot) {
      await db.insert(files).values({
        id: uuidv4(),
        userId: internalUserId,
        channelId: null,
        encrypted: false, // Root virtual folder isn't tied to a specific TG channel
        name: 'root',
        mimeType: 'drive/folder',
        size: 0,
        type: 'folder',
      });
    }

    // 6. Store Session
    await db
      .insert(sessions)
      .values({
        session: payload.session, // Storing the GramJS string
        refreshTokenHash: refreshTokenHash,
        userId: internalUserId,
        id: sessionId,
      })
      .onConflictDoUpdate({
        target: sessions.userId,
        set: {
          session: payload.session,
          refreshTokenHash: refreshTokenHash,
          userId: internalUserId,
        },
      });

    return {
      sessionId,
      refreshToken,
      internalUserId,
    };
  },

  async refresh(refreshToken: string) {
    const hash = this.hashToken(refreshToken);

    // Look up the session by the hashed refresh token
    const sessionRec = await db.query.sessions.findFirst({
      where: eq(sessions.refreshTokenHash, hash),
    });

    if (!sessionRec) {
      throw new Error('INVALID_REFRESH_TOKEN');
    }

    // Look up the user to populate the JWT payload
    const userRec = await db.query.users.findFirst({
      where: eq(users.userId, sessionRec.userId),
    });

    if (!userRec) throw new Error('USER_NOT_FOUND');

    return {
      userId: userRec.userId,
      name: userRec.name,
      sessionId: sessionRec.id,
    };
  },

  async logout(sessionId: string, tgSessionString?: string, userId: number) {
    if (tgSessionString) {
      try {
        const client = new TelegramClient(
          new StringSession(tgSessionString),
          Number(process.env.TG_API_ID),
          process.env.TG_API_HASH!,
          { connectionRetries: 1 },
        );
        await client.connect();
        await client.invoke(new Api.auth.LogOut());
        await client.disconnect();
        await client.destroy();
      } catch (error) {
        console.warn('[AuthService] Telegram logout failed or already revoked:', error);
      }

      await db.delete(sessions).where(eq(sessions.id, sessionId));
      await redisClient.del(`sessions:${sessionId}`);
    }
  },

  async createAttempt(authType: 'phone' | 'qr'): Promise<AuthAttemptData> {
    const attemptId = uuidv4();
    const attempt: AuthAttemptData = { id: attemptId, authType, state: 'created' };

    await redisClient.set(`auth_attempt:${attemptId}`, JSON.stringify(attempt), 'EX', 600);
    return attempt;
  },

  async getAttempt(attemptId: string): Promise<AuthAttemptData> {
    const attemptStr = await redisClient.get(`auth_attempt:${attemptId}`);
    if (!attemptStr) throw new Error('Attempt expired or not found');
    return JSON.parse(attemptStr) as AuthAttemptData;
  },

  async sendCode(attemptId: string, phoneNo: string): Promise<void> {
    const attempt = await this.getAttempt(attemptId);

    const client = new TelegramClient(
      new StringSession(''),
      Number(process.env.TG_API_ID),
      process.env.TG_API_HASH!,
      { connectionRetries: 1 },
    );

    await client.connect();

    const result = await client.sendCode(
      { apiId: Number(process.env.TG_API_ID), apiHash: process.env.TG_API_HASH! },
      phoneNo,
    );

    attempt.state = 'code_sent';
    attempt.phoneNo = phoneNo;
    attempt.phoneCodeHash = result.phoneCodeHash;
    attempt.tempSession = client.session.save() as unknown as string;

    await client.disconnect();
    await client.destroy();
    await redisClient.set(`auth_attempt:${attemptId}`, JSON.stringify(attempt), 'EX', 600);
  },

  async signInAttempt(attemptId: string, phoneCode: string): Promise<void> {
    const attempt = await this.getAttempt(attemptId);

    if (attempt.state !== 'code_sent' || !attempt.phoneCodeHash || !attempt.tempSession) {
      throw new Error('Invalid attempt state for sign-in');
    }

    const client = new TelegramClient(
      new StringSession(attempt.tempSession),
      Number(process.env.TG_API_ID),
      process.env.TG_API_HASH!,
      { connectionRetries: 1 },
    );

    await client.connect();

    try {
      await client.invoke(
        new Api.auth.SignIn({
          phoneNumber: attempt.phoneNo!,
          phoneCodeHash: attempt.phoneCodeHash,
          phoneCode,
        }),
      );

      // Success! Fetch user details to prepare the payload for /auth/login
      const me = (await client.getMe()) as Api.User;

      attempt.state = 'authenticated';
      attempt.session = {
        name: `${me.firstName || ''} ${me.lastName || ''}`.trim(),
        userName: me.username || '',
        userId: Number(me.id),
        isPremium: me.premium || false,
        session: client.session.save() as unknown as string,
      };
    } catch (error: any) {
      if (error.message.includes('SESSION_PASSWORD_NEEDED')) {
        attempt.state = 'password_required';
        attempt.tempSession = client.session.save() as unknown as string;
      } else {
        attempt.state = 'failed';
        throw error;
      }
    } finally {
      await client.disconnect();
      await client.destroy();
      await redisClient.set(`auth_attempt:${attemptId}`, JSON.stringify(attempt), 'EX', 600);
    }
  },

  async checkPasswordAttempt(attemptId: string, password: string): Promise<void> {
    const attempt = await this.getAttempt(attemptId);

    if (attempt.state !== 'password_required' || !attempt.tempSession) {
      throw new Error('Invalid attempt state for password check');
    }

    const client = new TelegramClient(
      new StringSession(attempt.tempSession),
      Number(process.env.TG_API_ID),
      process.env.TG_API_HASH!,
      { connectionRetries: 1 },
    );

    await client.connect();

    try {
      await client.signInWithPassword(
        { apiId: Number(process.env.TG_API_ID), apiHash: process.env.TG_API_HASH! },
        {
          password: async () => password,
          onError(err: Error) {
            throw err;
          },
        },
      );

      const me = (await client.getMe()) as Api.User;

      attempt.state = 'authenticated';
      attempt.session = {
        name: `${me.firstName || ''} ${me.lastName || ''}`.trim(),
        userName: me.username || '',
        userId: Number(me.id),
        isPremium: me.premium || false,
        session: client.session.save() as unknown as string,
      };
    } catch (error: any) {
      if (error && error.message && error.message.includes('PASSWORD_HASH_INVALID')) {
        // Optionally log the retry attempt
      } else {
        // Only fail permanently on other critical errors
        attempt.state = 'failed';
      }
      throw error;
    } finally {
      await client.disconnect();
      await client.destroy();
      await redisClient.set(`auth_attempt:${attemptId}`, JSON.stringify(attempt), 'EX', 600);
    }
  },
};
