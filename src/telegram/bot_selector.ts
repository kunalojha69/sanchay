import { redisClient } from '../cache/redis';

export type BotOp = 'stream' | 'upload';

export interface BotSelector {
  next(op: BotOp, userId: number, bots: string[]): Promise<{ token: string; index: number }>;
}

export class MemoryBotSelector implements BotSelector {
  private currIdx: Map<string, number> = new Map();

  private selectorKey(op: BotOp, userId: number): string {
    return `${op}:${userId}`;
  }

  public async next(
    op: BotOp,
    userId: number,
    bots: string[],
  ): Promise<{ token: string; index: number }> {
    if (!bots || bots.length === 0) {
      throw new Error('No bots available');
    }
    const key = this.selectorKey(op, userId);
    const idx = this.currIdx.get(key) || 0;
    this.currIdx.set(key, (idx + 1) % bots.length);
    return { token: bots[idx], index: idx };
  }
}

export class RedisBotSelector implements BotSelector {
  public async next(
    op: BotOp,
    userId: number,
    bots: string[],
  ): Promise<{ token: string; index: number }> {
    if (!bots || bots.length === 0) {
      throw new Error('No bots available');
    }
    const key = `teldrive:bot_idx:${op}:${userId}`;
    const idx = await redisClient.incr(key);

    // Convert to 0-based index and wrap around
    const actualIdx = (idx - 1) % bots.length;
    return { token: bots[actualIdx], index: actualIdx };
  }
}

export function newBotSelector(useRedis: boolean): BotSelector {
  if (useRedis) {
    return new RedisBotSelector();
  }
  return new MemoryBotSelector();
}
