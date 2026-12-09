import { Injectable, Logger } from '@nestjs/common';
import { parseEnrichmentCompleted } from '../messages/contracts.js';
import { maskAccessKey } from '../redact.js';
import { Topics } from '../messages/topics.js';
import { UnitOfWork } from '../ports/unit-of-work.js';
import { LogEvents } from '../log-events.js';

export type ProcessOutcome =
  | { outcome: 'approved' | 'rejected' }
  /** Mesma mensagem entregue de novo: nada muda (R6). */
  | { outcome: 'duplicate' }
  /** A chave não existe: a volta não cria nota (R4). */
  | { outcome: 'unknown_key' }
  /** Mensagem diferente para nota já decidida: ignorada (D3). */
  | { outcome: 'already_decided' }
  /** Envelope inválido: nunca será processável (D4). */
  | { outcome: 'malformed'; reason: string };

type Applied = Exclude<ProcessOutcome, { outcome: 'malformed' }>;

/**
 * Aplica a mensagem de volta do provedor à nota. Uma única transação (D8):
 *   1. trava a nota pela chave; sem nota, encerra sem gravar (R4);
 *   2. registra o messageId na inbox; se já estava lá, é reentrega (R6);
 *   3. a nota decide: se já estava decidida, ignora (D3); senão aprova ou rejeita (R2/R3).
 * O ack na fila só acontece depois do commit: se o processo cair entre os dois,
 * a mensagem volta e a inbox a descarta.
 */
@Injectable()
export class ApplyEnrichmentResult {
  private readonly logger = new Logger(ApplyEnrichmentResult.name);

  constructor(private readonly uow: UnitOfWork) {}

  async execute(rawMessage: unknown): Promise<ProcessOutcome> {
    const parsed = parseEnrichmentCompleted(rawMessage);
    if (!parsed.ok) {
      this.logger.error({
        event: LogEvents.INVOICE_RESULT_MALFORMED,
        reason: parsed.reason,
      });
      return { outcome: 'malformed', reason: parsed.reason };
    }
    const { messageId, accessKey, result } = parsed.message;

    const applied = await this.uow.run(
      async (ctx): Promise<Applied & { invoiceId?: string }> => {
        const invoice = await ctx.invoices.lockByAccessKey(accessKey);
        if (!invoice) return { outcome: 'unknown_key' };

        const isNew = await ctx.processedMessages.register(
          messageId,
          Topics.ENRICHMENT_COMPLETED,
          invoice.id,
        );
        if (!isNew) return { outcome: 'duplicate', invoiceId: invoice.id };

        const transition = invoice.apply(result, new Date());
        if (!transition) {
          return { outcome: 'already_decided', invoiceId: invoice.id };
        }
        await ctx.invoices.saveDecision(transition.invoice);
        return { outcome: transition.kind, invoiceId: invoice.id };
      },
    );

    this.log(applied, messageId, accessKey);
    return { outcome: applied.outcome };
  }

  private log(
    applied: Applied & { invoiceId?: string },
    messageId: string,
    accessKey: string,
  ): void {
    const base = { messageId, invoiceId: applied.invoiceId };
    switch (applied.outcome) {
      case 'approved':
        this.logger.log({ event: LogEvents.INVOICE_APPROVED, ...base });
        break;
      case 'rejected':
        this.logger.log({ event: LogEvents.INVOICE_REJECTED, ...base });
        break;
      case 'duplicate':
        this.logger.debug({
          event: LogEvents.INVOICE_RESULT_DUPLICATE,
          ...base,
        });
        break;
      case 'already_decided':
        this.logger.warn({
          event: LogEvents.INVOICE_RESULT_ALREADY_DECIDED,
          ...base,
        });
        break;
      case 'unknown_key':
        this.logger.warn({
          event: LogEvents.INVOICE_RESULT_UNKNOWN_KEY,
          messageId,
          accessKey: maskAccessKey(accessKey),
        });
        break;
    }
  }
}
