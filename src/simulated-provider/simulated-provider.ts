import { Injectable, Logger } from '@nestjs/common';
import { describeError } from '../application/describe-error.js';
import {
  buildEnrichmentCompleted,
  deriveMessageId,
  parseEnrichmentRequested,
} from '../application/messages/contracts.js';
import { Topics } from '../application/messages/topics.js';
import { MessageQueue } from '../application/ports/message-queue.js';
import { maskAccessKey } from '../application/redact.js';
import { AppConfig } from '../config/app-config.js';
import { PeriodicWorker } from '../interfaces/workers/periodic-worker.js';
import { resultFor, scenarioFor } from './scenarios.js';
import { LogEvents } from '../application/log-events.js';

export interface ProviderSummary {
  /** Requisições respondidas (pelo menos uma resposta publicada). */
  replied: number;
  /** Requisições que o provedor deixou sem resposta, de propósito. */
  silent: number;
  /** Requisições inválidas, mandadas para a fila morta. */
  malformed: number;
  /** Requisições devolvidas à fila por erro inesperado. */
  retried: number;
}

/**
 * Faz o papel do provedor externo: consome a mensagem de ida e publica a de
 * volta, só pela fila, como um processo à parte faria. Nunca é chamado pelo
 * request do cliente. O resultado vem da chave (ver scenarios.ts).
 *
 * É determinístico e idempotente: o messageId da resposta deriva do da
 * requisição, então se a requisição for reentregue a resposta não se duplica.
 * Só liga com SIMULATED_PROVIDER=true.
 */
@Injectable()
export class SimulatedProvider extends PeriodicWorker {
  protected readonly workerName = 'simulated-provider';
  private readonly logger = new Logger(SimulatedProvider.name);

  constructor(
    private readonly queue: MessageQueue,
    config: AppConfig,
  ) {
    super(config);
  }

  protected override isEnabled(): boolean {
    return this.config.workersEnabled && this.config.simulatedProviderEnabled;
  }

  protected run(): Promise<ProviderSummary> {
    return this.processBatch();
  }

  /** Uma rodada. Chamada pelo intervalo e direto nos testes. */
  async processBatch(limit = 20): Promise<ProviderSummary> {
    const summary: ProviderSummary = {
      replied: 0,
      silent: 0,
      malformed: 0,
      retried: 0,
    };
    const requests = await this.queue.claim(Topics.ENRICHMENT_REQUESTED, limit);

    for (const request of requests) {
      const parsed = parseEnrichmentRequested(request.payload);
      if (!parsed.ok) {
        this.logger.error({
          event: LogEvents.PROVIDER_REQUEST_MALFORMED,
          reason: parsed.reason,
        });
        await this.queue.deadLetter(request.id, parsed.reason);
        summary.malformed++;
        continue;
      }

      try {
        const { messageId, accessKey } = parsed.message;
        const scenario = scenarioFor(accessKey);
        if (scenario === 'silent') {
          summary.silent++;
          this.logger.log({
            event: LogEvents.PROVIDER_REQUEST_IGNORED,
            accessKey: maskAccessKey(accessKey),
            scenario,
          });
        } else {
          await this.reply(messageId, accessKey, scenario);
          summary.replied++;
        }
        await this.queue.ack(request.id);
      } catch (error) {
        summary.retried++;
        this.logger.warn({
          event: LogEvents.PROVIDER_REQUEST_FAILED,
          queueMessageId: request.id,
          error: describeError(error),
        });
        await this.queue.nack(request.id, describeError(error));
      }
    }
    return summary;
  }

  private async reply(
    requestMessageId: string,
    accessKey: string,
    scenario: Exclude<ReturnType<typeof scenarioFor>, 'silent'>,
  ): Promise<void> {
    const replyId = deriveMessageId(`${requestMessageId}:reply`);
    const reply = buildEnrichmentCompleted(
      resultFor(accessKey, scenario),
      replyId,
    );

    // O id da linha na fila também é derivado: reprocessar a requisição não duplica.
    await this.queue.publish({
      id: replyId,
      topic: Topics.ENRICHMENT_COMPLETED,
      payload: reply,
    });
    if (scenario === 'approved_twice') {
      // Mesma mensagem (mesmo messageId) entregue uma segunda vez.
      await this.queue.publish({
        id: deriveMessageId(`${replyId}:copy`),
        topic: Topics.ENRICHMENT_COMPLETED,
        payload: reply,
      });
    }
    this.logger.log({
      event: LogEvents.PROVIDER_REPLIED,
      accessKey: maskAccessKey(accessKey),
      scenario,
      messageId: replyId,
    });
  }
}
