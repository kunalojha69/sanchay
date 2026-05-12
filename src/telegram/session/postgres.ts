import { sessions } from '../../db/schema';
import { db } from '../../db';
import { eq } from 'drizzle-orm';
import { StringSession } from 'telegram/sessions';

export class PostgresSession extends StringSession {
  private userId: number;
  private isLoaded = false;

  constructor(userId: number, sessionStr: string = '') {
    super(sessionStr);
    this.userId = userId;
  }

  async loadData(): Promise<void> {
    if (this.isLoaded) return;

    const result = await db.query.sessions.findFirst({
      where: eq(sessions.userId, this.userId),
    });

    if (result && result.session) {
      const tempSession = new StringSession(result.session);
      // Ensure async loading from temp string takes effect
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

    const sessionDate = Math.floor(Date.now() / 1000);

    const existing = await db.query.sessions.findFirst({
      where: eq(sessions.userId, this.userId),
    });

    if (existing) {
      await db
        .update(sessions)
        .set({ session: sessionStr, sessionDate })
        .where(eq(sessions.userId, this.userId));
    }
  }
}
