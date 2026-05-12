import { Elysia } from 'elysia';
import { jwt } from '@elysiajs/jwt';
import { redisClient } from '../../cache/redis';
import { db } from '../../db';
import { eq } from 'drizzle-orm';
import { sessions } from '../../db/schema';

export interface JWTClaims {
  sub: string;
  name: string;
  userName: string;
  isPremium: boolean;
  sessionId: string;
  tgSession?: string;
  exp?: number;
  iat?: number;
  nbf?: number;
}

export interface AuthenticatedUser {
  userId: number;
  name: string;
  userName: string;
  isPremium: boolean;
  sessionId: string;
  tgSession?: string;
}

export const authMiddleware = (app: Elysia) =>
  app
    .use(
      jwt({
        name: 'jwt',
        secret: process.env.JWT_SECRET || 'super-secret-key',
      }),
    )
    .derive(
      async ({
        jwt,
        request,
        cookie: { access_token },
      }): Promise<{ user: AuthenticatedUser | null }> => {
        let token = access_token?.value;

        const authHeader = request.headers.get('authorization');
        if (!token && authHeader && authHeader.startsWith('Bearer ')) {
          token = authHeader.substring(7);
        }
        if (!token) return { user: null };

        const payload = (await jwt.verify(token)) as JWTClaims | false;
        if (!payload) return { user: null };

        const sessionKey = `sessions:${payload.sessionId}`;

        let tgSession = '';
        try {
          // 1. Try Redis Cache
          let sessionDataStr = await redisClient.get(sessionKey);

          if (sessionDataStr) {
            const sessionData = JSON.parse(sessionDataStr);
            tgSession = sessionData.TgSession || sessionData.tgSession;
          } else {
            // 2. Fallback to Database
            const [sessionRec] = await db
              .select()
              .from(sessions)
              // Ensure your schema has a sessionId field
              .where(eq(sessions.id, payload.sessionId))
              .limit(1);

            if (sessionRec) {
              tgSession = sessionRec.session;

              // Re-cache asynchronously to avoid blocking the current request
              redisClient
                .set(
                  sessionKey,
                  JSON.stringify({ tgSession, userId: sessionRec.userId }),
                  'EX',
                  86400,
                )
                .catch((e) => console.error('Redis Cache error:', e));
            } else {
              return { user: null };
            }
          }
        } catch (dbError) {
          console.error('[AuthMiddleware] Cache/DB Error:', dbError);
          return { user: null };
        }

        payload.tgSession = tgSession;

        return {
          user: {
            userId: parseInt(payload.sub, 10),
            name: payload.name,
            userName: payload.userName,
            isPremium: payload.isPremium,
            sessionId: payload.sessionId,
            tgSession: payload.tgSession,
          },
        };
      },
    );

export const requireAuth = (app: Elysia) =>
  app.use(authMiddleware).onBeforeHandle(({ user, set }) => {
    if (!user) {
      set.status = 401;
      return {
        error: 'Unauthorized',
        code: 401,
        message: 'Invalid or missing authentication token',
      };
    }
  });
