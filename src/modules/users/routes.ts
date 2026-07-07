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
  )
  .patch(
    '/channels',
    async ({ user, body, set }) => {
      try {
        return await userService.updateChannel(user!.userId, body.channelId);
      } catch (error: any) {
        set.status = 500;
        console.error('Error in [CHANNELS]:', error);
        return { message: error.message };
      }
    },
    {
      body: t.Object({
        channelId: t.Number(),
      }),
    },
  )
  .get('/me', async ({ user }) => {
    try {
      return await userService.me(user!.userId);
    } catch (error) {
      console.error(`Error in getting user data ${error}`);
      return { status: 500, message: `Error in getting data ${error}` };
    }
  });
