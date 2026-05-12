import Elysia, { t } from 'elysia';
import { requireAuth } from '../auth/middleware';
import { uploadService } from './service';

export const uploadRoutes = new Elysia({ prefix: '/api/uploads' })
  .use(requireAuth)

  .post(
    '/:id',
    async ({ user, params, query, request, set }) => {
      try {
        const arrayBuffer = await request.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        if (buffer.length === 0) {
          set.status = 400;
          return { code: 400, message: 'Empty payload recieved' };
        }

        const result = await uploadService.uploadChunk(user!.userId, {
          uploadId: params.id,
          partNo: query.partNo,
          fileName: query.fileName,
          channelId: query.channelId,
          buffer: buffer,
          size: buffer.length,
        });

        set.status = 200;
        return {
          name: result?.name,
          partId: result?.partId,
          channelId: result?.channelId,
          partNo: result?.partNo,
          size: result?.size,
          encrypted: result?.encrypted,
        };
      } catch (error: any) {
        console.error(`[Upload Route Error] File: ${query.fileName}, ${query.partNo},`, error);

        set.status = error.message.includes('NO_CHANNEL_AVAILABLE') ? 400 : 500;

        return {
          code: set.status,
          message: error.message || 'An unexpected error occurred during upload',
        };
      }
    },
    {
      params: t.Object({
        id: t.String(),
      }),
      query: t.Object({
        fileName: t.String(),
        partNo: t.Numeric(),
        channelId: t.Optional(t.Numeric()),
        encrypted: t.Optional(t.BooleanString()),
        hashing: t.Optional(t.BooleanString()),
      }),
    },
  )
  .get(
    '/stats',
    async ({ user, query }) => {
      const daysLimit = query.days ? parseInt(query.days, 10) : 7;
      return await uploadService.getUploadStats(user!.userId, daysLimit);
    },
    {
      query: t.Object({
        days: t.Optional(t.String()),
      }),
    },
  )
  .get(
    '/:id',
    async ({ user, params }) => {
      // Returns mapped parts by ID for frontend upload resumption
      return await uploadService.getUploadedPartsById(user!.userId, params.id);
    },
    {
      params: t.Object({
        id: t.String(),
      }),
    },
  )
  .delete(
    '/:id',
    async ({ user, params, set }) => {
      try {
        await uploadService.deleteUpload(user!.userId, params.id);
        set.status = 204;
        return null;
      } catch (err) {
        set.status = 500;
        return { message: 'Failed to cancel the upload chunks' };
      }
    },
    {
      params: t.Object({
        id: t.String(),
      }),
    },
  );
