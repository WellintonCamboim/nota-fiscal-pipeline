import {
  type NewOutboxEntry,
  type OutboxEntry,
  OutboxRepository,
} from '../../application/ports/outbox.repository.js';
import type { Db } from './prisma-invoice.repository.js';

export class PrismaOutboxRepository extends OutboxRepository {
  constructor(private readonly db: Db) {
    super();
  }

  async add(entry: NewOutboxEntry): Promise<void> {
    await this.db.outbox.create({
      data: {
        id: entry.id,
        invoiceId: entry.invoiceId,
        topic: entry.topic,
        payload: entry.payload as object,
      },
    });
  }

  async claimDue(limit: number): Promise<OutboxEntry[]> {
    // SKIP LOCKED: dois relays não pegam as mesmas linhas.
    return this.db.$queryRaw<OutboxEntry[]>`
      SELECT id, topic, payload, attempts FROM outbox
      WHERE status = 'PENDING' AND next_attempt_at <= now()
      ORDER BY created_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
  }

  async markPublished(id: string): Promise<void> {
    await this.db.$executeRaw`
      UPDATE outbox
      SET status = 'PUBLISHED', published_at = now(),
          attempts = attempts + 1, last_error = NULL
      WHERE id = ${id}::uuid`;
  }

  async markFailed(
    id: string,
    failure: { attempts: number; error: string; retryInMs: number },
  ): Promise<void> {
    await this.db.$executeRaw`
      UPDATE outbox
      SET attempts = ${failure.attempts}, last_error = ${failure.error},
          next_attempt_at = now() + (${failure.retryInMs}::float8 * interval '1 millisecond')
      WHERE id = ${id}::uuid`;
  }
}
