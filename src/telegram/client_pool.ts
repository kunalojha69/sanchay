import { TelegramClient } from 'telegram';

export class ClientPool {
  // Matches Go's map[string]*tgc.Client
  private clients: Map<string, TelegramClient> = new Map();

  // Matches Go's sync.Mutex / singleflight behavior
  private pendingLocks: Map<string, Promise<TelegramClient>> = new Map();

  /**
   * Retrieves an active client, or initializes it safely without race conditions.
   * @param key Unique identifier for the bot/user session
   * @param factory Async function that creates and connects the GramJS client
   */
  public async get(key: string, factory: () => Promise<TelegramClient>): Promise<TelegramClient> {
    // 1. Fast path: Client is already connected (Matches RLock in Go)
    const existingClient = this.clients.get(key);
    if (existingClient && existingClient.connected) {
      return existingClient;
    }

    // 2. Wait path: Another async call is currently connecting this client
    const pendingPromise = this.pendingLocks.get(key);
    if (pendingPromise) {
      return pendingPromise;
    }

    // 3. Create path: Lock, initialize, and cache (Matches Lock/Unlock in Go)
    const connectPromise = (async () => {
      try {
        const client = await factory();
        this.clients.set(key, client);
        return client;
      } catch (error) {
        console.error(`[ClientPool] Failed to initialize client ${key}:`, error);
        throw error;
      } finally {
        // Always remove the lock when done, whether success or fail
        this.pendingLocks.delete(key);
      }
    })();

    // Store the promise in the lock map
    this.pendingLocks.set(key, connectPromise);
    return connectPromise;
  }

  /**
   * Gracefully disconnects and removes a client from the pool.
   */
  public async remove(key: string): Promise<void> {
    const client = this.clients.get(key);
    if (client) {
      this.clients.delete(key);
      await client.disconnect();
      console.log(`[ClientPool] Disconnected and removed client: ${key}`);
    }
  }

  /**
   * Shutdown hook for closing the server gracefully.
   */
  public async closeAll(): Promise<void> {
    const disconnects = Array.from(this.clients.values()).map((c) => c.disconnect());
    await Promise.all(disconnects);
    this.clients.clear();
  }
}

// Export a singleton instance like in teldrive
export const tgPool = new ClientPool();
