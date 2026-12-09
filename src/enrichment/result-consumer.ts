import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { MessageQueue } from '../messaging/message-queue.js';
import { Topics } from '../messaging/topics.js';
import { PeriodicWorker } from '../workers/periodic-worker.js';
import {
  ProcessOutcome,
  ProcessResultService,
} from './process-result.service.js';

export type ConsumerSummary = Partial<
  Record<ProcessOutcome['outcome'], number>
> & {
  /** Mensagens cujo processamento lançou erro e foram devolvidas à fila. */
  retried: number;
};

/**
 * Consome as mensagens de volta do provedor. ack só depois de o serviço
 * confirmar a transação; erro inesperado vira nack (a fila reentrega com espera);
 * mensagem malformada vai direto para a fila morta, pois nunca será válida.
 */
@Injectable()
export class ResultConsumer extends PeriodicWorker {
  protected readonly workerName = 'result-consumer';
  private readonly logger = new Logger(ResultConsumer.name);

  constructor(
    private readonly queue: MessageQueue,
    private readonly service: ProcessResultService,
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
        const result = await this.service.process(message.payload);
        if (result.outcome === 'malformed') {
          await this.queue.deadLetter(message.id, result.reason);
        } else {
          await this.queue.ack(message.id);
        }
        summary[result.outcome] = (summary[result.outcome] ?? 0) + 1;
      } catch (error) {
        summary.retried++;
        this.logger.warn({
          event: 'invoice.result.processing_failed',
          queueMessageId: message.id,
          attempts: message.attempts,
          error: String(error),
        });
        await this.queue.nack(message.id, String(error).slice(0, 500));
      }
    }
    return summary;
  }
}
