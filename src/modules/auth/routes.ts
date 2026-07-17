import { Elysia, t } from 'elysia';
import { authService } from './service';
import { authMiddleware, requireAuth } from './middleware';

const JWT_SESSION_TIME = 86400 * 30; // 30 days
const ALLOWED_USERS: string[] | undefined = process.env.ALLOWED_USERS?.trim().split(',');

export const authRoutes = new Elysia({ prefix: '/api/auth' })
  .use(authMiddleware)
  .post(
    '/login',
    async ({ body, jwt, cookie: { access_token, refresh_token }, set }) => {
      try {
        // 1. Delegate complex logic to the Service
        const { sessionId, refreshToken, internalUserId } = await authService.login(
          {
            session: body.session,
            userId: typeof body.userId === 'string' ? parseInt(body.userId, 10) : body.userId,
            name: body.name,
            userName: body.userName,
            isPremium: body.isPremium ?? false,
          },
          ALLOWED_USERS,
        );

        const now = Math.floor(Date.now() / 1000);

        // 2. Sign the JWT
        const jwtToken = await jwt.sign({
          sub: internalUserId.toString(),
          name: body.name,
          userName: body.userName,
          isPremium: body.isPremium ?? false,
          sessionId: sessionId,
          exp: now + JWT_SESSION_TIME,
          iat: now,
        });

        // 3. Set standard Elysia Cookies
        access_token.value = jwtToken;
        access_token.path = '/';
        access_token.httpOnly = true;
        access_token.maxAge = JWT_SESSION_TIME;

        refresh_token.value = refreshToken;
        refresh_token.path = '/api/auth/refresh';
        refresh_token.httpOnly = true;
        refresh_token.maxAge = 315360000; // 10 years

        set.status = 204;
        return;
      } catch (error: any) {
        set.status = error.message === 'USER_NOT_ALLOWED' ? 403 : 500;
        return { error: error.message };
      }
    },
    {
      body: t.Object({
        session: t.String(),
        userId: t.Union([t.Number(), t.String()]),
        name: t.String(),
        userName: t.String(),
        isPremium: t.Optional(t.Boolean()),
      }),
    },
  )
  // --- ATTEMPT ROUTES ---

  // 1. Create Attempt
  .post(
    '/attempts',
    async ({ body, set }) => {
      try {
        const attempt = await authService.createAttempt(body.authType);
        set.status = 201;
        return { id: attempt.id, authType: attempt.authType, state: attempt.state };
      } catch (error: any) {
        set.status = 400;
        return { code: 400, message: error.message };
      }
    },
    { body: t.Object({ authType: t.Union([t.Literal('phone'), t.Literal('qr')]) }) },
  )

  // 2. Poll Attempt State (Frontend calls this in a loop)
  .get('/attempts/:id', async ({ params, set }) => {
    try {
      const attempt = await authService.getAttempt(params.id);

      // We only return what the frontend is allowed to see
      const response: any = { id: attempt.id, authType: attempt.authType, state: attempt.state };

      // If successful, attach the payload the frontend needs to hand off to /login
      if (attempt.state === 'authenticated' && attempt.session) {
        response.session = attempt.session;
      }

      return response;
    } catch (error: any) {
      set.status = 404;
      return { code: 404, message: error.message };
    }
  })

  // 3. Send SMS Code
  .post(
    '/attempts/:id/phone/send-code',
    async ({ params, body, set }) => {
      try {
        await authService.sendCode(params.id, body.phoneNo);
        set.status = 204; // No Content is expected here
        return;
      } catch (error: any) {
        set.status = 400;
        return { code: 400, message: error.message };
      }
    },
    { body: t.Object({ phoneNo: t.String() }) },
  )

  // 4. Sign In with SMS Code
  .post(
    '/attempts/:id/phone/sign-in',
    async ({ params, body, set }) => {
      try {
        await authService.signInAttempt(params.id, body.phoneCode);
        set.status = 204;
        return;
      } catch (error: any) {
        set.status = 400;
        return { code: 400, message: error.message };
      }
    },
    { body: t.Object({ phoneCode: t.String() }) },
  )

  // 5. Submit 2FA Password (if required)
  .post(
    '/attempts/:id/password',
    async ({ params, body, set }) => {
      try {
        await authService.checkPasswordAttempt(params.id, body.password);
        set.status = 204;
        return;
      } catch (error: any) {
        set.status = 400;
        return { code: 400, message: error.message };
      }
    },
    { body: t.Object({ password: t.String() }) },
  )
  .post('/refresh', async ({ request, cookie: { refresh_token, access_token }, jwt, set }) => {
    // Extract token
    let rToken = refresh_token?.value;
    if (!rToken) {
      const authHeader = request.headers.get('authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) rToken = authHeader.substring(7);
    }

    if (!rToken) {
      set.status = 401;
      return { error: 'Missing refresh token' };
    }

    try {
      // Fetch session from service
      const user = await authService.refresh(rToken);
      const now = Math.floor(Date.now() / 1000);

      // Sign new JWT
      const jwtToken = await jwt.sign({
        sub: user.userId.toString(),
        name: user.name,
        sessionId: user.sessionId,
        exp: now + JWT_SESSION_TIME,
        iat: now,
      });

      // Update cookie
      access_token.value = jwtToken;
      access_token.path = '/';
      access_token.httpOnly = true;
      access_token.maxAge = JWT_SESSION_TIME;

      return { success: true, message: 'Token refreshed' };
    } catch (error: any) {
      set.status = 401;
      return { error: error.message };
    }
  })
  .use(requireAuth)
  .get('/session', async ({ user }) => {
    return {
      name: user!.name,
      userName: user!.userName,
      isPremium: user!.isPremium,
      userId: user!.userId,
      sessionId: user!.sessionId,
    };
  })
  .post('/logout', async ({ user, cookie: { access_token, refresh_token }, set }) => {
    try {
      await authService.logout(user!.sessionId, user!.tgSession, user!.userId);
    } catch (error) {
      console.warn('[AuthRoute] Logout non-fatal error:', error);
    }

    access_token.value = '';
    access_token.maxAge = 0;
    access_token.path = '/';

    refresh_token.value = '';
    refresh_token.maxAge = 0;
    refresh_token.path = '/api/auth/refresh';

    set.status = 204;
    return;
  });
