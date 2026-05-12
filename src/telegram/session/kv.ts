import { kvDb } from '../../db/kv';
import { StringSession } from 'telegram/sessions';

export class KVSession extends StringSession {
  private kvKey: string;
  private isLoaded = false;

  constructor(kvKey: string, sessionStr: string = '') {
    super(sessionStr);
    this.kvKey = kvKey;
  }

  async loadData(): Promise<void> {
    if (this.isLoaded) return;

    const statement = kvDb.prepare('SELECT value FROM session_kv WHERE key = ?');
    const existing = statement.get(this.kvKey) as { value: Uint8Array | null };

    if (existing && existing.value) {
      const decoded = new TextDecoder().decode(existing.value);
      const tempSession = new StringSession(decoded);
      await tempSession.load();
      if (tempSession.authKey) {
        this.setDC(tempSession.dcId, tempSession.serverAddress, tempSession.port);
        this.authKey = tempSession.authKey;
      }
    }
    this.isLoaded = true;
  }

  async saveData(): Promise<void> {
    const sessionStr = super.save();
    const encoded = new TextEncoder().encode(sessionStr);

    const statement = kvDb.prepare('INSERT OR REPLACE INTO session_kv (key, value) VALUES (?, ?)');
    statement.run(this.kvKey, encoded);
  }
}
