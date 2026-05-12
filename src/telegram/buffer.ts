export class TelegramBuffer {
  private buf: Uint8Array;
  private offset: number;

  constructor(buf: Uint8Array = new Uint8Array(0)) {
    this.buf = buf;
    this.offset = 0;
  }

  public isEmpty(): boolean {
    return this.buf.length - this.offset <= 0;
  }

  public buffer(): Uint8Array {
    return this.buf.subarray(this.offset);
  }

  public increment(n: number): void {
    this.offset += n;
  }
}
