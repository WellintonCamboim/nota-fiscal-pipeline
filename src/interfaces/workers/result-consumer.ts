import { Injectable, Logger } from '@nestjs/common';
import { describeError } from '../../application/describe-error.js';
import { Topics } from '../../application/messages/topics.js';
import { MessageQueue } from '../../application/ports/message-queue.js';
import {
  ApplyEnrichmentResult,
  type ProcessOutcome,
} from '../../application/use-cases/apply-enrichment-result.js';
import { AppConfig } from '../../config/app-config.js';
import { PeriodicWorker } from './periodic-worker.js';
import { LogEvents } from '../../application/log-events.js';

export type ConsumerSummary = Partial<
  Record<ProcessOutcome['outcome'], number>
> & {
  /** Mensagens cujo processamento lançou erro e foram devolvidas à fila. */
  retried: number;
};

/**
 * Consome as mensagens de volta do provedor. ack só depois de o caso de uso
 * confirmar a transação; erro inesperado vira nack (a fila reentrega com espera);
 * mensagem malformada vai direto para a fila morta, pois nunca será válida.
 */
@Injectable()
export class ResultConsumer extends PeriodicWorker {
  protected readonly workerName = 'result-consumer';
  private readonly logger = new Logger(ResultConsumer.name);

  constructor(
    private readonly queue: MessageQueue,
    private readonly applyResult: ApplyEnrichmentResult,
    config: AppConfig,
  ) {
    super(config);
  }

  protected run(): Promise<ConsumerSummary> {
    return this.processBatch();
  }

  /** Uma rodada. Chamada pelo intervalo em produção e direto nos testes. */
  async processBatch(limit = 20): Promise<ConsumerSummary> {
    const summary: ConsumerSummary = { retried: 0 };
    const messages = await this.queue.claim(Topics.ENRICHMENT_COMPLETED, limit);

    for (const message of messages) {
      try {
        const result = await this.applyResult.execute(message.payload);
        if (result.outcome === 'malformed') {
          await this.queue.deadLetter(message.id, result.reason);
        } else {
          await this.queue.ack(message.id);
        }
        summary[result.outcome] = (summary[result.outcome] ?? 0) + 1;
      } catch (error) {
        summary.retried++;
        this.logger.warn({
          event: LogEvents.INVOICE_RESULT_PROCESSING_FAILED,
          queueMessageId: message.id,
          attempts: message.attempts,
          error: describeError(error),
        });
        await this.queue.nack(message.id, describeError(error));
      }
    }
    return summary;
  }
}
