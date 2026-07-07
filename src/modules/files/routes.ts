import { Elysia, status, t } from 'elysia';
import { requireAuth } from '../auth/middleware';
import { fileService } from './service';

export const fileRoutes = new Elysia({ prefix: '/api/files' })
  .use(requireAuth)

  .get(
    '/',
    async ({ user, query }) => {
      return await fileService.listfiles(user!.userId, query.parentId, query.query, query.type);
    },
    {
      query: t.Object({
        parentId: t.Optional(t.String()),
        query: t.Optional(t.String()),
        sort: t.Optional(t.String()),
        type: t.Optional(t.String()),
      }),
    },
  )
  .get('/stats', async ({ user, set }) => {
    try {
      return await fileService.usageStats(user!.userId);
    } catch (error) {
      console.error('[STATS ERROR] error occured while getting stats', error);
      set.status = 500;
      return { message: `Internal Server Error ${error}` };
    }
  })
  .get('/trash', async ({ user, set }) => {
    try {
      return await fileService.trash(user!.userId);
    } catch (error) {
      console.error(`[TRASH ERROR] error in getting trash ${error}`);
      set.status = 500;
      return { message: `Internal Server Error ${error}` };
    }
  })

  .get(
    '/:id',
    async ({ user, params }) => {
      return await fileService.getFileById(user!.userId, params.id);
    },
    {
      params: t.Object({
        id: t.String(),
      }),
    },
  )

  .get(
    '/:id/content',
    async ({ user, params, query, headers }) => {
      try {
        const forceDownload = query.download === '1';
        return await fileService.getFileStream(
          user!.userId,
          params.id,
          headers.range,
          forceDownload,
        );
      } catch (error) {
        console.error(`[FILE STREAMING ERROR] - ${error}`);
        return { status: 500, message: `Error in streming file ${error}` };
      }
    },
    {
      params: t.Object({
        id: t.String(),
      }),
      query: t.Object({
        download: t.Optional(t.String()),
      }),
    },
  )

  .post(
    '/',
    async ({ user, body }) => {
      if (body.type === 'folder') {
        return await fileService.createFolder(user!.userId, body.name, body.parentId);
      }

      // File Mapping path (Finalizing uploads)
      if (body.type === 'file') {
        return await fileService.createFile(user!.userId, {
          name: body.name,
          mimeType: body.mimeType! || 'application/octet-stream',
          size: body.size || 0,
          parentId: body.parentId,
          uploadId: body.uploadId,
          channelId: body.channelId,
          parts: body.parts as any,
          encrypted: body.encrypted,
        });
      }

      throw new Error('Invalid file type specified');
    },
    {
      body: t.Object({
        name: t.String(),
        type: t.String(), // 'folder' or 'file'
        parentId: t.Optional(t.String()),
        mimeType: t.Optional(t.String()),
        size: t.Optional(t.Number()),
        uploadId: t.Optional(t.String()),
        channelId: t.Optional(t.Number()),
        parts: t.Optional(
          t.Array(
            t.Object({
              id: t.Number(),
              salt: t.Optional(t.String()),
              size: t.Number(),
            }),
          ),
        ),
        encrypted: t.Optional(t.Boolean()),
      }),
    },
  )
  .post(
    '/:id/copy',
    async ({ params, body, user, set }) => {
      try {
        return await fileService.copyFile(user!.userId, params.id, body.parentId);
      } catch (error: any) {
        set.status = 500;
        console.error(`Error in Copying File:`, error);
        return { message: `Internal Server Error: ${error.message}` };
      }
    },
    {
      body: t.Object({
        parentId: t.String(),
      }),
      params: t.Object({ id: t.String() }),
    },
  )
  .patch(
    '/:id',
    async ({ params, body, user }) => {
      try {
        return await fileService.updateFile(user!.userId, params.id, body);
      } catch (error) {
        console.error(`[UPDATE ROUTE ERROR]: ${error}`);
        return { status: 500, message: `Internal Server Error: ${error}` };
      }
    },
    {
      body: t.Object({
        name: t.Optional(t.String()),
        parentId: t.Optional(t.Union([t.String(), t.Null()])),
        status: t.Optional(t.String()),
      }),
    },
  )
  .delete(
    '/:id',
    async ({ params, user, set }) => {
      try {
        return await fileService.deleteFile(user!.userId, params.id);
      } catch (error) {
        console.error(`[DELETE ROUTE ERROR]: ${error}`);
        set.status = 500;
        return { status: 500, message: `Internal Server Error: ${error}` };
      }
    },
    {
      params: t.Object({ id: t.String() }),
    },
  )
  .post(
    '/delete',
    async ({ user, body, set }) => {
      try {
        return await fileService.deleteFilesBulk(user!.userId, body.ids);
      } catch (error) {
        console.error(`[BULK DELETE ROUTE ERROR]: ${error}`);
        set.status = 500;
        return { message: `Internal Server Error: ${error}` };
      }
    },
    {
      body: t.Object({ ids: t.Array(t.String()) }),
    },
  )
  .post(
    '/move',
    async ({ user, body, set }) => {
      try {
        return await fileService.moveFilesBulk(user!.userId, body.ids, body.destinationParent);
      } catch (error) {
        console.error(`[BULK MOVE ROUTE ERROR]: ${error}`);
        set.status = 500;
        return { status: 500, message: `Internal Server Error: ${error}` };
      }
    },
    {
      body: t.Object({
        ids: t.Array(t.String()),
        destinationParent: t.Union([t.String(), t.Null()]),
      }),
    },
  );
