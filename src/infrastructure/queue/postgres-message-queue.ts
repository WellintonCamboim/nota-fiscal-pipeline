import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../persistence/prisma.service.js';
import { backoffMs } from '../../application/backoff.js';
import {
  ClaimedMessage,
  MessageQueue,
  PublishInput,
} from '../../application/ports/message-queue.js';

/**
 * Fila em tabela (queue_messages). Cada claim trava a mensagem por um tempo
 * (visibility timeout); se o consumidor não der ack nem nack nesse prazo, ela
 * volta a ser entregue. Mensagens que estouram o limite de entregas vão para
 * DEAD, que faz o papel de fila morta.
 */
@Injectable()
export class PostgresMessageQueue extends MessageQueue {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {
    super();
  }

  async publish({ id, topic, payload }: PublishInput): Promise<void> {
    const json = JSON.stringify(payload);
    if (id) {
      // Idempotente: o relay pode republicar a mesma mensagem do outbox.
      await this.prisma.$executeRaw`
        INSERT INTO queue_messages (id, topic, payload)
        VALUES (${id}::uuid, ${topic}, ${json}::jsonb)
        ON CONFLICT (id) DO NOTHING`;
      return;
    }
    await this.prisma.$executeRaw`
      INSERT INTO queue_messages (topic, payload)
      VALUES (${topic}, ${json}::jsonb)`;
  }

  async claim(topic: string, limit: number): Promise<ClaimedMessage[]> {
    const { queueMaxAttempts, queueVisibilityTimeoutMs } = this.config;

    // Quem expirou depois da última entrega permitida não volta mais: DEAD.
    await this.prisma.$executeRaw`
      UPDATE queue_messages
      SET status = 'DEAD', locked_until = NULL
      WHERE topic = ${topic} AND status = 'PROCESSING'
        AND locked_until < now() AND attempts >= ${queueMaxAttempts}`;

    // SKIP LOCKED: dois consumidores simultâneos nunca pegam a mesma mensagem.
    // O RETURNING do UPDATE não garante ordem; o SELECT final reordena por criação.
    return this.prisma.$queryRaw<ClaimedMessage[]>`
      WITH claimed AS (
        UPDATE queue_messages
        SET status = 'PROCESSING',
            attempts = attempts + 1,
            locked_until = now() + (${queueVisibilityTimeoutMs}::float8 * interval '1 millisecond')
        WHERE id IN (
          SELECT id FROM queue_messages
          WHERE topic = ${topic}
            AND ((status = 'PENDING' AND available_at <= now())
              OR (status = 'PROCESSING' AND locked_until < now()))
          ORDER BY created_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
        RETURNING id, topic, payload, attempts, created_at)
      SELECT id, topic, payload, attempts FROM claimed ORDER BY created_at`;
  }

  async ack(id: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE queue_messages
      SET status = 'DONE', completed_at = now(), locked_until = NULL
      WHERE id = ${id}::uuid AND status = 'PROCESSING'`;
  }

  async nack(id: string, error: string): Promise<void> {
    const { queueMaxAttempts, backoffBaseMs, backoffMaxMs } = this.config;
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ attempts: number }[]>`
        SELECT attempts FROM queue_messages
        WHERE id = ${id}::uuid AND status = 'PROCESSING'
        FOR UPDATE`;
      if (rows.length === 0) return;

      const { attempts } = rows[0];
      if (attempts >= queueMaxAttempts) {
        await tx.$executeRaw`
          UPDATE queue_messages
          SET status = 'DEAD', last_error = ${error}, locked_until = NULL
          WHERE id = ${id}::uuid`;
        return;
      }
      const delay = backoffMs(attempts, backoffBaseMs, backoffMaxMs);
      await tx.$executeRaw`
        UPDATE queue_messages
        SET status = 'PENDING', last_error = ${error}, locked_until = NULL,
            available_at = now() + (${delay}::float8 * interval '1 millisecond')
        WHERE id = ${id}::uuid`;
    });
  }

  async deadLetter(id: string, error: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE queue_messages
      SET status = 'DEAD', last_error = ${error}, locked_until = NULL
      WHERE id = ${id}::uuid AND status = 'PROCESSING'`;
  }
}
