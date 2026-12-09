import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { backoffMs } from '../backoff.js';
import { describeError } from '../describe-error.js';
import { MessageQueue } from '../ports/message-queue.js';
import { UnitOfWork } from '../ports/unit-of-work.js';
import { LogEvents } from '../log-events.js';

export interface PublishResult {
  published: number;
  failed: number;
}

/**
 * Publica na fila as mensagens gravadas no outbox (R7). Uma falha ao publicar
 * não perde a nota nem a mensagem: o registro continua pendente e é tentado de
 * novo com espera exponencial. O id do outbox é o id da mensagem na fila, então
 * republicar depois de uma falha parcial não duplica nada.
 */
@Injectable()
export class PublishOutbox {
  private readonly logger = new Logger(PublishOutbox.name);

  constructor(
    private readonly uow: UnitOfWork,
    private readonly queue: MessageQueue,
    private readonly config: AppConfig,
  ) {}

  async execute(limit = 50): Promise<PublishResult> {
    const { backoffBaseMs, backoffMaxMs } = this.config;
    const result: PublishResult = { published: 0, failed: 0 };

    await this.uow.run(
      async (ctx) => {
        const entries = await ctx.outbox.claimDue(limit);

        for (const entry of entries) {
          let publishError: unknown;
          try {
            await this.queue.publish({
              id: entry.id,
              topic: entry.topic,
              payload: entry.payload,
            });
          } catch (error) {
            publishError = error;
          }

          if (publishError === undefined) {
            await ctx.outbox.markPublished(entry.id);
            result.published++;
            continue;
          }

          const attempts = entry.attempts + 1;
          const retryInMs = backoffMs(attempts, backoffBaseMs, backoffMaxMs);
          await ctx.outbox.markFailed(entry.id, {
            attempts,
            error: describeError(publishError),
            retryInMs,
          });
          result.failed++;
          this.logger.warn({
            event: LogEvents.OUTBOX_PUBLISH_FAILED,
            messageId: entry.id,
            attempts,
            retryInMs,
          });
        }
      },
      { timeoutMs: 30_000 },
    );

    return result;
  }
}
