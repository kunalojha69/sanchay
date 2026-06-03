import { TelegramClient } from 'telegram';
import { Api } from 'telegram';
import { TelegramMultiReader } from './tg_reader';
import { redisClient } from '../cache/redis';
import type { ChunkSource } from './tg_reader';
import bigInt from 'big-integer';

import { Cipher, Decrypter } from '../utils/cipher';

export interface Part {
  id: number;
  salt?: string;
  size: number;
  decryptedSize: number;
}

export interface FileRef {
  id: string;
  channelId: number;
  encrypted: boolean;
  name: string;
  size: number;
  parts: Part[];
}

export interface Range {
  start: number;
  end: number;
  partNo: number;
}

function calculatePartByteRanges(start: number, end: number, partSize: number): Range[] {
  const ranges: Range[] = [];
  const startPart = Math.floor(start / partSize);
  const endPart = Math.floor(end / partSize);

  for (let part = startPart; part <= endPart; part++) {
    const partStart = Math.max(start - part * partSize, 0);
    const partEnd = Math.min(partSize - 1, end - part * partSize);
    ranges.push({
      start: partStart,
      end: partEnd,
      partNo: part,
    });
  }
  return ranges;
}

export class Reader {
  private file: FileRef;
  private parts: Part[];
  private ranges: Range[];
  private pos: number;
  private reader: TelegramMultiReader | Decrypter | null;
  private remaining: number;
  private config: any; // We'll interface this properly
  private client: TelegramClient;
  private concurrency: number;
  private botId: string;

  constructor(
    client: TelegramClient,
    file: FileRef,
    parts: Part[],
    start: number,
    end: number,
    config: any,
    botId: string,
    concurrency: number = 2,
  ) {
    let size = parts[0].size;
    if (file.encrypted) {
      size = parts[0].decryptedSize;
    }

    this.file = file;
    this.parts = parts;
    this.remaining = end - start + 1;
    this.ranges = calculatePartByteRanges(start, end, size);
    this.config = config;
    this.client = client;
    this.botId = botId;
    this.concurrency = concurrency;
    this.pos = 0;
    this.reader = null;
  }

  public async initializeReader() {
    this.reader = await this.getPartReader();
  }

  public async read(size?: number): Promise<{ value?: Uint8Array; done: boolean }> {
    if (this.remaining <= 0) {
      return { done: true };
    }

    if (!this.reader) {
      await this.initializeReader();
    }

    const { value, done } = await this.reader!.read(size);
    if (value) {
      this.remaining -= value.length;
    }

    if (done && this.remaining > 0) {
      await this.moveToNextPart();
      // Retry once after reading next part
      if (this.reader) {
        const res = await this.reader.read(size);
        if (res.value) {
          this.remaining -= res.value.length;
        }
        return res;
      } else {
        return { done: true };
      }
    }

    return { value, done };
  }

  public async close() {
    if (this.reader) {
      this.reader.close();
      this.reader = null;
    }
  }

  private async moveToNextPart() {
    if (this.reader) {
      this.reader.close();
    }
    this.pos++;
    if (this.pos < this.ranges.length) {
      await this.initializeReader();
    } else {
      this.reader = null;
    }
  }

  private async getPartReader(): Promise<TelegramMultiReader | Decrypter> {
    if (this.pos < 0 || this.pos >= this.ranges.length) {
      throw new Error(`Reader position ${this.pos} out of range`);
    }

    const currentRange = this.ranges[this.pos];
    if (currentRange.partNo < 0 || currentRange.partNo >= this.parts.length) {
      throw new Error(`Part number ${currentRange.partNo} out of range`);
    }

    const partId = this.parts[currentRange.partNo].id;
    const cacheKey = `teldrive:location:${this.botId}:${this.file.id}:${partId}`;

    const chunkSrc: ChunkSource = {
      chunkSize: (start: number, end: number) => {
        // Teldrive's compute
        let limit = Math.ceil((end - start + 1) / (1024 * 512)) * 1024 * 512;
        if (limit > 1024 * 512) limit = 1024 * 512;
        return limit;
      },
      // chunk: async (offset: number, limit: number) => {
      //   let cachedLoc = await redisClient.get(cacheKey);
      //   let location;

      //   if (cachedLoc) {
      //     location = JSON.parse(cachedLoc); // Assuming we serialize the Location
      //   } else {
      //     // Need to fetch from Telegram
      //     // const messages = (await this.client.invoke(
      //     //   new Api.channels.GetMessages({
      //     //     channel: new Api.InputChannel({
      //     //       channelId: bigInt(this.file.channelId),
      //     //       accessHash: bigInt(0),
      //     //     }),
      //     //     id: [new Api.InputMessageID({ id: partId })],
      //     //   }),
      //     // )) as any;

      //     const messages = await this.client.getMessages(this.file.channelId, {
      //       ids: [partId],
      //     });

      //     if (!messages || messages.length === 0 || !messages[0]) {
      //       throw new Error(`Message ID ${partId} not found in Channel ${this.file.channelId}`);
      //     }

      //     const msg = messages[0];

      //     if (!(msg.media instanceof Api.MessageMediaDocument) || !msg.media.document) {
      //       throw new Error(`Message ID ${partId} does not contain a valid document.`);
      //     }

      //     const document = msg.media.document as Api.Document;

      //     location = new Api.InputDocumentFileLocation({
      //       id: document.id,
      //       accessHash: document.accessHash,
      //       fileReference: document.fileReference,
      //       thumbSize: '',
      //     });

      //     await redisClient.set(cacheKey, JSON.stringify(location), 'EX', 1800); // 30 min cache
      //   }

      //   const res = (await this.client.invoke(
      //     new Api.upload.GetFile({
      //       location:
      //         location instanceof Api.InputDocumentFileLocation
      //           ? location
      //           : new Api.InputDocumentFileLocation(location),
      //       offset: bigInt(offset),
      //       limit,
      //     }),
      //   )) as Api.upload.File;

      //   return new Uint8Array(res.bytes);
      // },
      chunk: async (offset: number, limit: number) => {
        // 🚀 We update the cache key with "v2" to instantly invalidate the old corrupted Redis data!
        const cacheKey = `teldrive:loc:v2:${this.botId}:${this.file.id}:${partId}`;

        let cachedLoc = await redisClient.get(cacheKey);
        let location;

        if (cachedLoc) {
          // --- 1. LOAD FROM CACHE (Safely reconstruct BigInts and Buffers) ---
          const parsed = JSON.parse(cachedLoc);
          location = new Api.InputDocumentFileLocation({
            id: bigInt(parsed.id),
            accessHash: bigInt(parsed.accessHash),
            fileReference: Buffer.from(parsed.fileReference, 'base64'), // Decode Base64 back to Buffer
            thumbSize: '',
          });
        } else {
          // --- 2. FETCH FROM TELEGRAM ---
          const messages = await this.client.getMessages(this.file.channelId, {
            ids: [partId],
          });

          if (!messages || messages.length === 0 || !messages[0]) {
            throw new Error(`Message ID ${partId} not found in Channel ${this.file.channelId}`);
          }

          const msg = messages[0];

          if (
            !msg.media ||
            !(msg.media instanceof Api.MessageMediaDocument) ||
            !msg.media.document
          ) {
            throw new Error(`Message ID ${partId} does not contain a valid document.`);
          }

          const document = msg.media.document as Api.Document;

          location = new Api.InputDocumentFileLocation({
            id: document.id,
            accessHash: document.accessHash,
            fileReference: document.fileReference,
            thumbSize: '',
          });

          // --- 3. SAVE TO CACHE (Safely serialize to Strings and Base64) ---
          const cacheData = {
            id: document.id.toString(),
            accessHash: document.accessHash.toString(),
            fileReference: document.fileReference.toString('base64'), // Encode Buffer to Base64
          };

          await redisClient.set(cacheKey, JSON.stringify(cacheData), 'EX', 1800); // 30 min cache
        }

        const res = (await this.client.invoke(
          new Api.upload.GetFile({
            location: location, // It is now guaranteed to be perfectly formatted!
            offset: bigInt(offset),
            limit,
          }),
        )) as Api.upload.File;

        return new Uint8Array(res.bytes);
      },
    };

    let reader: TelegramMultiReader | Decrypter;

    if (this.file.encrypted) {
      const salt = this.parts[this.ranges[this.pos].partNo].salt;
      if (!salt) {
        throw new Error('Encrypted file part is missing salt');
      }

      const cipher = new Cipher(this.config.encryptionKey, salt);
      const openFn = async (underlyingOffset: number, underlyingLimit: number) => {
        const partSize = this.parts[this.ranges[this.pos].partNo].size;
        let end = partSize - 1;

        if (underlyingLimit >= 0) {
          end = Math.min(partSize - 1, underlyingOffset + underlyingLimit - 1);
        }

        return new TelegramMultiReader(underlyingOffset, end, this.concurrency, chunkSrc);
      };

      reader = await cipher.decryptDataSeek(
        openFn,
        currentRange.start,
        currentRange.end - currentRange.start + 1,
      );
    } else {
      reader = new TelegramMultiReader(
        currentRange.start,
        currentRange.end,
        this.concurrency,
        chunkSrc,
      );
    }

    return reader;
  }
}
