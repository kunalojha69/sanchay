import { Elysia, t } from 'elysia';
import { requireAuth } from '../auth/middleware';
import { userService } from './service';

export const userRoutes = new Elysia({ prefix: '/api/users' })
  .use(requireAuth)

  // --- Get / Add Bots ---
  .post(
    '/bots',
    async ({ user, body }) => {
      try {
        await userService.addBots(user!.userId, body.bots);
        return { status: 204, message: 'Bot added successfully' };
      } catch (error) {
        console.log(`[BOT ADDING ERROR]: ${error}`);
        return { status: 500, message: `Error while adding bot: ${error}` };
      }
    },
    {
      body: t.Object({
        bots: t.Array(t.String()),
      }),
    },
  )

  // --- Get / Create Channels ---
  .get('/channels', async ({ user }) => {
    return await userService.listChannels(user!.userId);
  })

  .post(
    '/channels',
    async ({ user, body }) => {
      return await userService.createChannel(user!.userId, body.channelName);
    },
    {
      body: t.Object({
        channelName: t.String(),
      }),
    },
  );
