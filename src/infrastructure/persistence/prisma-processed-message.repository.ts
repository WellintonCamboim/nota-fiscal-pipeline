import { ProcessedMessageRepository } from '../../application/ports/processed-message.repository.js';
import type { Db } from './prisma-invoice.repository.js';

export class PrismaProcessedMessageRepository extends ProcessedMessageRepository {
  constructor(private readonly db: Db) {
    super();
  }

  async register(
    messageId: string,
    topic: string,
    invoiceId: string,
  ): Promise<boolean> {
    const inserted = await this.db.$queryRaw<{ message_id: string }[]>`
      INSERT INTO processed_messages (message_id, topic, invoice_id)
      VALUES (${messageId}::uuid, ${topic}, ${invoiceId}::uuid)
      ON CONFLICT (message_id) DO NOTHING
      RETURNING message_id`;
    return inserted.length > 0;
  }
}
