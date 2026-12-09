import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { backoffMs } from '../messaging/backoff.js';
import { MessageQueue } from '../messaging/message-queue.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PeriodicTask } from '../workers/periodic-task.js';

interface OutboxRow {
  id: string;
  topic: string;
  payload: unknown;
  attempts: number;
}

export interface RelayResult {
  published: number;
  failed: number;
}

/**
 * Publica na fila as mensagens gravadas no outbox (R7). Uma falha ao publicar
 * não perde a nota nem a mensagem: o registro continua PENDING e é tentado de
 * novo com espera exponencial. O id do outbox é o id da mensagem na fila, então
 * republicar depois de uma falha parcial não duplica nada.
 */
@Injectable()
export class OutboxRelay
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly task: PeriodicTask;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: MessageQueue,
    private readonly config: AppConfig,
  ) {
    this.task = new PeriodicTask('outbox-relay', config.workerIntervalMs, () =>
      this.processBatch(),
    );
  }

  onApplicationBootstrap(): void {
    if (this.config.workersEnabled) this.task.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.task.stop();
  }

  /** Uma rodada. Chamada pelo intervalo em produção e direto nos testes. */
  async processBatch(limit = 50): Promise<RelayResult> {
    const { backoffBaseMs, backoffMaxMs } = this.config;
    const result: RelayResult = { published: 0, failed: 0 };

    await this.prisma.$transaction(
      async (tx) => {
        // SKIP LOCKED: dois relays não pegam as mesmas linhas.
        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT id, topic, payload, attempts FROM outbox
          WHERE status = 'PENDING' AND next_attempt_at <= now()
          ORDER BY created_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED`;

        for (const row of rows) {
          try {
            await this.queue.publish({
              id: row.id,
              topic: row.topic,
              payload: row.payload,
            });
            await tx.$executeRaw`
              UPDATE outbox
              SET status = 'PUBLISHED', published_at = now(),
                  attempts = attempts + 1, last_error = NULL
              WHERE id = ${row.id}::uuid`;
            result.published++;
          } catch (error) {
            const attempts = row.attempts + 1;
            const delay = backoffMs(attempts, backoffBaseMs, backoffMaxMs);
            await tx.$executeRaw`
              UPDATE outbox
              SET attempts = ${attempts}, last_error = ${String(error).slice(0, 500)},
                  next_attempt_at = now() + (${delay}::float8 * interval '1 millisecond')
              WHERE id = ${row.id}::uuid`;
            result.failed++;
            this.logger.warn({
              event: 'outbox.publish_failed',
              messageId: row.id,
              attempts,
              retryInMs: delay,
            });
          }
        }
      },
      { timeout: 30_000 },
    );

    return result;
  }
}
