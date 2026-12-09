import { Injectable, Logger } from '@nestjs/common';
import {
  type InvalidAccessKeyCode,
  validateAccessKey,
} from '../../domain/access-key.js';
import type { Invoice } from '../../domain/invoice.js';
import { buildEnrichmentRequested } from '../messages/contracts.js';
import { Topics } from '../messages/topics.js';
import { UnitOfWork } from '../ports/unit-of-work.js';
import { LogEvents } from '../log-events.js';

export type CreateInvoiceResult =
  | { kind: 'invalid'; code: InvalidAccessKeyCode }
  | { kind: 'created'; invoice: Invoice }
  /** A chave já existia: retry do cliente, devolve a nota existente (D2). */
  | { kind: 'existing'; invoice: Invoice };

/**
 * Recebe a chave de acesso e abre a nota. A nota nasce em ANALISE (R1) e a
 * mensagem de ida é gravada no outbox na MESMA transação (R7). Nada é publicado
 * nem aprovado aqui: o request não fala com o provedor.
 */
@Injectable()
export class CreateInvoice {
  private readonly logger = new Logger(CreateInvoice.name);

  constructor(private readonly uow: UnitOfWork) {}

  async execute(rawAccessKey: unknown): Promise<CreateInvoiceResult> {
    const validation = validateAccessKey(rawAccessKey);
    if (!validation.valid) return { kind: 'invalid', code: validation.code };
    const { accessKey } = validation;

    const result = await this.uow.run(
      async (ctx): Promise<CreateInvoiceResult> => {
        // O banco decide quem cria, num único passo: uma nota por chave (R5).
        const created = await ctx.invoices.insertIfAbsent(accessKey);
        if (!created) {
          const existing = await ctx.invoices.findByAccessKey(accessKey);
          if (!existing) throw new Error('Nota existente não encontrada');
          return { kind: 'existing', invoice: existing };
        }

        const message = buildEnrichmentRequested({
          invoiceId: created.id,
          accessKey: created.accessKey,
        });
        await ctx.outbox.add({
          id: message.messageId,
          invoiceId: created.id,
          topic: Topics.ENRICHMENT_REQUESTED,
          payload: message,
        });
        return { kind: 'created', invoice: created };
      },
    );

    if (result.kind !== 'invalid') {
      this.logger.log({
        event:
          result.kind === 'created'
            ? LogEvents.INVOICE_CREATED
            : LogEvents.INVOICE_POST_IDEMPOTENT_HIT,
        invoiceId: result.invoice.id,
      });
    }
    return result;
  }
}
