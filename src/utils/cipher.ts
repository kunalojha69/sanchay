import crypto from 'node:crypto';
import nacl from 'tweetnacl';

const FILE_MAGIC = 'TELDRIVE\x00\x00';
const FILE_MAGIC_SIZE = 10;
const FILE_NONCE_SIZE = 24;
const FILE_HEADER_SIZE = FILE_MAGIC_SIZE + FILE_NONCE_SIZE;
const BLOCK_HEADER_SIZE = 16;
const BLOCK_DATA_SIZE = 64 * 1024;
const BLOCK_SIZE = BLOCK_HEADER_SIZE + BLOCK_DATA_SIZE;

export class Cipher {
  private dataKey: Uint8Array;

  constructor(password: string, salt: string) {
    const keySize = 32 + 32 + 16; // dataKey + nameKey + nameTweak
    const saltBuffer = Buffer.from(salt, 'utf-8');
    const key = crypto.scryptSync(password, saltBuffer, keySize, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 32 * 1024 * 1024,
    });
    this.dataKey = new Uint8Array(key.buffer, key.byteOffset, 32);
  }

  // Corresponds to Go's calculateUnderlying
  static calculateUnderlying(
    offset: number,
    limit: number,
  ): { underlyingOffset: number; underlyingLimit: number; discard: number; blocks: number } {
    const blocks = Math.floor(offset / BLOCK_DATA_SIZE);
    const discard = offset % BLOCK_DATA_SIZE;

    const underlyingOffset = FILE_HEADER_SIZE + blocks * BLOCK_SIZE;
    let underlyingLimit = -1;

    if (limit >= 0) {
      const bytesToRead = limit - (BLOCK_DATA_SIZE - discard);
      let blocksToRead = 1;

      if (bytesToRead > 0) {
        const extraBlocksToRead = Math.floor(bytesToRead / BLOCK_DATA_SIZE);
        const endBytes = bytesToRead % BLOCK_DATA_SIZE;
        blocksToRead += extraBlocksToRead + (endBytes !== 0 ? 1 : 0);
      }

      underlyingLimit = blocksToRead * BLOCK_SIZE;
    }

    return { underlyingOffset, underlyingLimit, discard, blocks };
  }

  public async decryptDataSeek(
    openFn: (underlyingOffset: number, underlyingLimit: number) => Promise<any>,
    offset: number,
    limit: number,
  ) {
    const dec = new Decrypter(this, openFn, offset, limit);
    await dec.waitForInit();
    return dec;
  }

  public getDataKey(): Uint8Array {
    return this.dataKey;
  }
}

export class Decrypter {
  private cipher: Cipher;
  private openFn: (underlyingOffset: number, underlyingLimit: number) => Promise<any>;
  private rc: any | null = null;
  private limit: number;
  private buf: Uint8Array = new Uint8Array(0);
  private bufIndex: number = 0;
  private isClosed: boolean = false;
  private initialNonce: Uint8Array = new Uint8Array(FILE_NONCE_SIZE);
  private currentNonce: Uint8Array = new Uint8Array(FILE_NONCE_SIZE);
  private initPromise: Promise<void>;

  constructor(
    cipher: Cipher,
    openFn: (underlyingOffset: number, underlyingLimit: number) => Promise<any>,
    offset: number,
    limit: number,
  ) {
    this.cipher = cipher;
    this.openFn = openFn;
    this.limit = limit;

    // This constructor handles fetching the header and initiating the required seek.
    this.initPromise = this.init(offset, limit);
    this.initPromise.catch((err) => {
      console.error('[Decrypter] Init Error:', err);
    });
  }

  public async waitForInit() {
    await this.initPromise;
  }

  private incrementNonce(nonce: Uint8Array) {
    let i = 0;
    while (i < nonce.length) {
      nonce[i]++;
      if (nonce[i] !== 0) break;
      i++;
    }
  }

  private addNonce(nonce: Uint8Array, blocks: number) {
    let carry = 0;
    let x = BigInt(blocks);
    for (let i = 0; i < 8; i++) {
      const digit = nonce[i];
      const xDigit = Number(x & 0xffn);
      x >>= 8n;
      carry += digit + xDigit;
      nonce[i] = carry & 0xff;
      carry >>= 8;
    }
    if (carry !== 0) {
      let i = 8;
      while (i < nonce.length) {
        nonce[i] += carry;
        if (nonce[i] !== 0) break;
        i++;
      }
    }
  }

  private async readExactly(stream: any, size: number): Promise<Uint8Array | null> {
    const out = new Uint8Array(size);
    let filled = 0;
    while (filled < size) {
      const { value, done } = await stream.read(size - filled);
      if (value) {
        out.set(value, filled);
        filled += value.length;
      }
      if (done && (!value || value.length === 0)) {
        if (filled === 0) return null; // EOF
        break; // Partial read
      }
    }
    return out.subarray(0, filled);
  }

  private async init(offset: number, limit: number) {
    // 1. Initial connect to fetch header
    const { underlyingOffset, underlyingLimit, discard, blocks } = Cipher.calculateUnderlying(
      offset,
      limit,
    );

    let needsRangeSeek = false;

    if (offset === 0 && limit < 0) {
      this.rc = await this.openFn(0, -1);
    } else if (offset === 0) {
      this.rc = await this.openFn(0, FILE_HEADER_SIZE + underlyingLimit);
    } else {
      this.rc = await this.openFn(0, FILE_HEADER_SIZE);
      needsRangeSeek = true;
    }

    // Fetch the 34-byte file header
    const header = await this.readExactly(this.rc, FILE_HEADER_SIZE);

    if (!header || header.length < FILE_HEADER_SIZE) {
      throw new Error('file is too short to be encrypted');
    }

    const magicStr = Buffer.from(header.subarray(0, FILE_MAGIC_SIZE)).toString('utf-8');
    if (magicStr !== FILE_MAGIC) {
      throw new Error('not an encrypted file - bad magic string');
    }

    this.initialNonce.set(header.subarray(FILE_MAGIC_SIZE, FILE_HEADER_SIZE));
    this.currentNonce.set(this.initialNonce);

    if (needsRangeSeek) {
      if (this.rc) await this.rc.close();

      this.currentNonce.set(this.initialNonce);
      this.addNonce(this.currentNonce, blocks);

      this.rc = await this.openFn(underlyingOffset, underlyingLimit);
      await this.fillBuffer();

      if (discard > this.buf.length) {
        throw new Error('Seek beyond end of file');
      }
      this.bufIndex = discard;
    }
  }

  private async fillBuffer(): Promise<void> {
    const rawBlock = await this.readExactly(this.rc, BLOCK_SIZE);
    if (!rawBlock) {
      throw new Error('EOF during block fetch');
    }
    if (rawBlock.length <= BLOCK_HEADER_SIZE) {
      throw new Error('file has truncated block header');
    }

    const decrypted = nacl.secretbox.open(rawBlock, this.currentNonce, this.cipher.getDataKey());
    if (!decrypted) {
      throw new Error('failed to decrypt block (bad MAC/Key)');
    }

    this.buf = decrypted;
    this.bufIndex = 0;
    this.incrementNonce(this.currentNonce);
  }

  public async read(size?: number): Promise<{ value?: Uint8Array; done: boolean }> {
    if (this.isClosed || this.limit === 0) {
      return { done: true };
    }

    // Safety yield check for initialization
    if (!this.rc && !this.isClosed) {
      await new Promise((r) => setTimeout(r, 5));
    }

    try {
      if (this.bufIndex >= this.buf.length) {
        // Need more data
        await this.fillBuffer();
      }

      let toCopy = this.buf.length - this.bufIndex;
      if (this.limit >= 0 && this.limit < toCopy) {
        toCopy = this.limit;
      }
      if (size && size < toCopy) {
        toCopy = size;
      }

      const chunk = this.buf.subarray(this.bufIndex, this.bufIndex + toCopy);
      this.bufIndex += toCopy;

      if (this.limit >= 0) {
        this.limit -= toCopy;
      }

      return { value: chunk, done: false };
    } catch (err: any) {
      if (err.message === 'EOF during block fetch') {
        return { done: true };
      }
      throw err;
    }
  }

  public async close() {
    this.isClosed = true;
    if (this.rc) {
      await this.rc.close();
    }
  }
}
