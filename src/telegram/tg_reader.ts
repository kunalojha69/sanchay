import { TelegramBuffer } from './buffer';

export interface ChunkSource {
  chunk(offset: number, limit: number): Promise<Uint8Array>;
  chunkSize(start: number, end: number): number;
}

export class TelegramMultiReader {
  private offset: number;
  private limit: number;
  private chunkSize: number;
  private bufferChan: TelegramBuffer[] = [];
  private cur: TelegramBuffer | null = null;
  private concurrency: number;
  private leftCut: number;
  private rightCut: number;
  private totalParts: number;
  private currentPart: number = 0;
  private chunkSrc: ChunkSource;
  private isClosed: boolean = false;
  private fatalError?: Error;

  // To handle the async buffer pushing (replacing go channels)
  private waiters: Array<(buffer: TelegramBuffer | null) => void> = [];

  constructor(start: number, end: number, concurrency: number, chunkSrc: ChunkSource) {
    this.chunkSize = chunkSrc.chunkSize(start, end);
    this.offset = start - (start % this.chunkSize);

    this.limit = end - start + 1;
    this.concurrency = concurrency;
    this.leftCut = start - this.offset;
    this.rightCut = (end % this.chunkSize) + 1;
    this.totalParts = Math.floor((end - this.offset + this.chunkSize) / this.chunkSize);
    this.chunkSrc = chunkSrc;

    // Start background fetching process
    this.fillBuffer().catch((err) => {
      this.close(err);
    });
  }

  // To support Web Streams easily, we expose read as async
  public async read(size?: number): Promise<{ value?: Uint8Array; done: boolean }> {
    if (this.fatalError) {
      throw this.fatalError;
    }

    if (this.limit <= 0 || this.isClosed) {
      return { done: true };
    }

    if (!this.cur || this.cur.isEmpty()) {
      const nextBuf = await this.nextBuffer();
      if (!nextBuf) {
        return { done: true };
      }
      this.cur = nextBuf;
    }

    const available = this.cur.buffer();
    const readSize = size
      ? Math.min(size, this.limit, available.length)
      : Math.min(this.limit, available.length);

    // Uint8Array.prototype.subarray is zero-copy in JS
    const slice = available.subarray(0, readSize);
    this.cur.increment(readSize);
    this.limit -= readSize;

    return { value: slice, done: false };
  }

  public close(err?: Error) {
    this.isClosed = true;
    if (err) {
      this.fatalError = err;
      console.error('Fatal MTProto Stream Error', err.message);
    }
    // Release all waiters
    while (this.waiters.length > 0) {
      const wait = this.waiters.shift();
      if (wait) wait(null);
    }
  }

  private async nextBuffer(): Promise<TelegramBuffer | null> {
    if (this.bufferChan.length > 0) {
      return this.bufferChan.shift() || null;
    }

    if (this.isClosed || this.currentPart >= this.totalParts) {
      return null;
    }

    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private pushBuffer(buf: TelegramBuffer) {
    if (this.isClosed) return;
    if (this.waiters.length > 0) {
      const wait = this.waiters.shift();
      if (wait) wait(buf);
    } else {
      this.bufferChan.push(buf);
    }
  }

  private async fillBuffer() {
    while (this.currentPart < this.totalParts && !this.isClosed) {
      await this.fillBatch();
    }
    this.close(); // Finish cleanly
  }

  private async fillBatch() {
    const promises: Promise<void>[] = [];
    const batchSize = Math.min(this.concurrency, this.totalParts - this.currentPart);

    // To maintain order, we keep buffers in an array and push them sequentially once resolving
    const buffers: TelegramBuffer[] = new Array(batchSize);

    for (let i = 0; i < batchSize; i++) {
      const partIdx = this.currentPart + i;
      const currentOffset = this.offset + partIdx * this.chunkSize;
      const limit = this.chunkSize;

      promises.push(
        (async (idx) => {
          let chunk = await this.chunkSrc.chunk(currentOffset, limit);

          if (this.totalParts === 1) {
            chunk = chunk.subarray(this.leftCut, this.rightCut);
          } else if (partIdx === 0) {
            chunk = chunk.subarray(this.leftCut);
          } else if (partIdx + 1 === this.totalParts) {
            chunk = chunk.subarray(0, this.rightCut);
          }

          buffers[idx] = new TelegramBuffer(chunk);
        })(i),
      );
    }

    await Promise.all(promises);

    if (this.isClosed) return;

    // Sequentially push to maintain correct file bytes order
    for (const buf of buffers) {
      this.pushBuffer(buf);
    }

    this.currentPart += batchSize;
  }
}
