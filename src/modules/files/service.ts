import { and, asc, desc, eq, inArray, isNull, sql, SQL, ne, like, sum, count } from 'drizzle-orm';
import { files, uploads, channels } from '../../db/schema';
import { db } from '../../db';
import { Reader, type FileRef } from '../../telegram';
import { PostgresSession } from '../../telegram/session/postgres';
import { TelegramClient } from 'telegram';
import { parseRange } from '../../utils/http_range';
import { ClientPool } from '../../telegram/client_pool';
import { KVSession } from '../../telegram/session/kv';
import { bots } from '../../db/schema';
import { newBotSelector } from '../../telegram/bot_selector';

const pool = new ClientPool();

export const fileService = {
  async listfiles(userId: number, parentId?: string, query?: string, typeFilter?: string) {
    const conditions: SQL[] = [eq(files.userId, userId), eq(files.status, 'active')];
    const searchTerm = query?.trim();

    if (parentId) {
      conditions.push(eq(files.parentId, parentId));
    } else {
      conditions.push(isNull(files.parentId));
    }

    if (typeFilter) {
      conditions.push(like(files.mimeType, `${typeFilter}/%`));
    }

    if (searchTerm) {
      conditions.push(sql`sanchay.clean_name(${files.name}) &@ ${searchTerm}`);

      return await db.query.files.findMany({
        where: and(...conditions, ne(files.name, 'root')),
        orderBy: [desc(files.type), desc(files.updatedAt)],
        limit: 50,
      });
    }
    return await db.query.files.findMany({
      where: and(...conditions, ne(files.name, 'root')),
      orderBy: [desc(files.type), desc(files.updatedAt)],
      limit: 50,
    });
  },

  async getFileById(userId: number, fileId: string) {
    const file = await db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.userId, userId)),
    });

    if (!file) throw new Error('FILE_NOT_FOUND');
    return file;
  },

  async createFolder(userId: number, name: string, parentId?: string) {
    const [newFolder] = await db
      .insert(files)
      .values({
        userId,
        name,
        type: 'folder',
        mimeType: 'drive/folder',
        size: 0,
        parentId: parentId || null,
        status: 'active',
        encrypted: false,
      })
      .returning();

    return newFolder;
  },

  async createFile(
    userId: number,
    payload: {
      name: string;
      mimeType: string;
      size: number;
      parentId?: string;
      uploadId?: string; // Links to chunked uploads
      encrypted?: boolean;
      channelId?: number;
      parts?: { id: number; salt?: string; size: number }[];
    },
  ) {
    let resolvedChannelId = payload.channelId;

    // 1. Resolve Channel ID (if not provided, fetch user's selected/default channel)
    if (!resolvedChannelId) {
      const defaultChannel = await db.query.channels.findFirst({
        where: and(eq(channels.userId, userId), eq(channels.selected, true)),
      });
      resolvedChannelId = defaultChannel?.channelId;
      if (!resolvedChannelId) {
        // Fallback to finding ANY channel they own if no default is selected
        const anyChannel = await db.query.channels.findFirst({
          where: eq(channels.userId, userId),
        });
        resolvedChannelId = anyChannel?.channelId;
      }
      if (!resolvedChannelId) throw new Error('NO_CHANNEL_AVAILABLE');
    }

    let finalParts = payload.parts || [];

    // 2. Gather Parts from Uploads table if uploadId is provided
    if (payload.uploadId && finalParts.length === 0) {
      const uploadChunks = await db.query.uploads.findMany({
        where: eq(uploads.uploadId, payload.uploadId),
        orderBy: [asc(uploads.partNo)], // Ensure ordered assembly
      });

      if (uploadChunks.length === 0 && payload.size > 0) {
        throw new Error('No upload chunks found for this file');
      }

      finalParts = uploadChunks.map((chunk) => ({
        id: chunk.partId,
        salt: chunk.salt || undefined,
        size: chunk.size,
      }));
    }

    // 3. Create the unified file entry inside a Transaction constraints
    const [newFile] = await db.transaction(async (tx) => {
      // Upsert the main file record
      const [insertResult] = await tx
        .insert(files)
        .values({
          userId,
          name: payload.name,
          type: 'file',
          mimeType: payload.mimeType,
          size: payload.size,
          parentId: payload.parentId || null,
          channelId: resolvedChannelId,
          status: 'active',
          parts: finalParts.length > 0 ? finalParts : null,
          encrypted: payload.encrypted ?? false,
        })
        .returning();

      // Clean up the temporary upload chunks now that the file is unified
      if (payload.uploadId) {
        await tx.delete(uploads).where(eq(uploads.uploadId, payload.uploadId));
      }

      return [insertResult];
    });

    return newFile;
  },

  async getFileStream(
    userId: number,
    fileId: string,
    rangeHeader?: string,
    forceDownload?: boolean,
  ) {
    const fileRecord = await db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.userId, userId)),
    });

    if (!fileRecord || fileRecord.type !== 'file') {
      throw new Error('FILE_NOT_FOUND_OR_IS_FOLDER');
    }

    if (!fileRecord.channelId) {
      throw new Error('CORRUPTED_FILE_NO_CHANNEL');
    }

    let tgClient: TelegramClient;
    let readerBotId: string;

    // 1. Check if the user has any bots registered
    const userBots = await db.query.bots.findMany({
      where: eq(bots.userId, userId),
    });

    if (userBots.length > 0) {
      // --- BOT POOL PATH (Fast & Distributed) ---
      const tokens = userBots.map((b) => b.token);
      const selector = newBotSelector(true); // Uses RedisBotSelector for cross-server load balancing
      const { token: selectedToken } = await selector.next('stream', userId, tokens);

      tgClient = await pool.get(`bot_${selectedToken}`, async () => {
        const sessionStore = new KVSession(selectedToken);
        await sessionStore.loadData();
        const newClient = new TelegramClient(
          sessionStore,
          Number(process.env.TG_API_ID),
          process.env.TG_API_HASH!,
          { connectionRetries: 3 },
        );
        await newClient.connect();
        await newClient.start({ botAuthToken: selectedToken });
        return newClient;
      });

      // Use the token as the unique ID so Redis caches the file location per bot
      readerBotId = selectedToken;
    } else {
      // --- USER ACCOUNT PATH (Fallback) ---
      const sessionStore = new PostgresSession(userId);
      await sessionStore.loadData();

      tgClient = await pool.get(`user_${userId}`, async () => {
        const newClient = new TelegramClient(
          sessionStore,
          Number(process.env.TG_API_ID),
          process.env.TG_API_HASH!,
          { connectionRetries: 3 },
        );
        await newClient.connect();
        return newClient;
      });

      readerBotId = userId.toString();
    }

    const partsArray = Array.isArray(fileRecord.parts) ? fileRecord.parts : [];

    const fileRef: FileRef = {
      id: fileRecord.id,
      channelId: Number(fileRecord.channelId),
      parts: partsArray.map((p: any) => ({
        id: p.id,
        salt: p.salt,
        size: p.size || Number(fileRecord.size),
        decryptedSize: Number(fileRecord.size),
      })),
      size: Number(fileRecord.size),
      encrypted: fileRecord.encrypted,
      name: fileRecord.name,
    };

    let start = 0;
    let end = fileRef.size - 1;

    if (rangeHeader) {
      const ranges = parseRange(rangeHeader, fileRef.size);
      start = ranges[0].start;
      end = ranges[0].end;
    }

    const chunkSize = end - start + 1;

    const reader = new Reader(
      tgClient,
      fileRef,
      fileRef.parts,
      start,
      end,
      { encryptionKey: process.env.ENCRYPTION_KEY },
      readerBotId,
      parseInt(process.env.TG_DOWNLOAD_THREADS || '4', 10),
    );

    let isCancelled = false;
    const stream = new ReadableStream({
      async start(controller) {
        try {
          await reader.initializeReader();
          while (!isCancelled) {
            const { value, done } = await reader.read();
            if (value && !isCancelled) {
              try {
                controller.enqueue(value);
              } catch (e: any) {
                if (e.code === 'ERR_INVALID_STATE') {
                  isCancelled = true;
                  break;
                }
                throw e;
              }
            }
            if (done) {
              break;
            }
          }

          if (!isCancelled) {
            try {
              controller.close();
            } catch (e) {}
          }
        } catch (error) {
          if (!isCancelled) {
            console.error('Streaming error: ', error);
            controller.error(error);
          }
        } finally {
          await reader.close();
        }
      },
      cancel() {
        isCancelled = true;
        reader.close();
      },
    });

    const headers = new Headers();
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Type', fileRecord.mimeType || 'application/octet-stream');

    if (forceDownload) {
      headers.set('Content-Disposition', `attachment; filename="${fileRecord.name}"`);
    } else {
      headers.set('Content-Disposition', `inline; filename="${fileRecord.name}"`);
    }

    if (rangeHeader) {
      headers.set('Content-Range', `bytes ${start}-${end}/${fileRef.size}`);
      headers.set('Content-Length', chunkSize.toString());
      return new Response(stream, { status: 206, headers });
    }

    headers.set('Content-Length', fileRef.size.toString());
    return new Response(stream, { status: 200, headers });
  },

  async updateFile(
    userId: number,
    fileId: string,
    updates: { name?: string; parentId?: string | null; status?: string },
  ) {
    const updateData: any = { updatedAt: new Date().toISOString() };
    if (updates.name !== undefined) updateData.name = updates.name;
    if (updates.parentId !== undefined) updateData.parentId = updates.parentId;
    if (updates.status !== undefined) updateData.status = updates.status;

    const [updatedFile] = await db
      .update(files)
      .set(updateData)
      .where(and(eq(files.userId, userId), eq(files.id, fileId)))
      .returning();

    if (!updatedFile) throw new Error('FILE_NOT_FOUND');
    return updatedFile;
  },

  async deleteFile(userId: number, fileId: string) {
    // The Recursive CTE: Marks the file/folder AND all nested children as 'deleted'
    // in exactly one database roundtrip!
    await db.execute(sql`
      WITH RECURSIVE folder_tree AS (
        -- Base Case: Select the exact file or folder the user clicked delete on
        SELECT id 
        FROM sanchay.files 
        WHERE id = ${fileId} AND user_id = ${userId}
        
        UNION ALL
        
        -- Recursive Step: Recursively find all children whose parent_id is in the tree
        SELECT f.id 
        FROM sanchay.files f
        INNER JOIN folder_tree ft ON f.parent_id = ft.id
      )
      UPDATE sanchay.files
      SET status = 'trash', updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT id FROM folder_tree);
    `);

    // The API responds instantly. The background cron job will handle the Telegram cleanup later!
    return { success: true, message: 'Files moved to trash' };
  },
  async deleteFilesBulk(userId: number, fileIds: string[]) {
    if (fileIds.length === 0) return { success: true };

    await db.execute(sql`
      WITH RECURSIVE folder_tree AS (
        SELECT id 
        FROM sanchay.files 
        WHERE id IN ${fileIds} AND user_id = ${userId}
        
        UNION ALL
        
        SELECT f.id 
        FROM sanchay.files f
        INNER JOIN folder_tree ft ON f.parent_id = ft.id
      )
      UPDATE sanchay.files
      SET status = 'trash', updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT id FROM folder_tree);
    `);

    return { success: true, message: 'Files moved to trash' };
  },
  async moveFilesBulk(userId: number, fileIds: string[], destinationParentId: string | null) {
    if (fileIds.length === 0) return { success: true };

    await db
      .update(files)
      .set({
        parentId: destinationParentId,
        updatedAt: new Date().toISOString(),
      })
      .where(and(inArray(files.id, fileIds), eq(files.userId, userId)));

    return { success: true, message: 'Files moved successfully' };
  },

  async usageStats(userId: number) {
    const conditions: SQL[] = [eq(files.userId, userId), eq(files.status, 'active')];

    const stats = await db
      .select({ totalSize: sum(files.size), totalFiles: count(files.id) })
      .from(files)
      .where(and(...conditions));

    return stats[0];
  },

  async trash(userId: number) {
    const trashFiles = await db.query.files.findMany({
      where: and(eq(files.userId, userId), eq(files.status, 'trash')),
      limit: 500,
      orderBy: desc(files.updatedAt),
    });

    return trashFiles;
  },

  async copyFile(userId: number, fileId: string, parentId: string) {
    const [orgFile] = await db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.id, fileId)));

    if (!orgFile) throw new Error('FILE_NOT_FOUND');

    const { id, createdAt, updatedAt, ...fileData } = orgFile;

    const [copiedFile] = await db
      .insert(files)
      .values({ ...fileData, parentId: parentId, name: `${orgFile.name} (copy)` })
      .returning();

    if (!copiedFile) throw new Error('FILE_NOT_FOUND');

    return copiedFile;
  },
};
