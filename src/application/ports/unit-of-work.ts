import type { InvoiceRepository } from './invoice.repository.js';
import type { OutboxRepository } from './outbox.repository.js';
import type { ProcessedMessageRepository } from './processed-message.repository.js';

/** Repositórios ligados à mesma transação. */
export interface TransactionContext {
  invoices: InvoiceRepository;
  outbox: OutboxRepository;
  processedMessages: ProcessedMessageRepository;
}

/**
 * Unidade de trabalho: tudo o que `work` grava confirma junto ou não confirma
 * (é assim que a nota e a mensagem de ida entram na mesma transação, R7).
 */
export abstract class UnitOfWork {
  abstract run<T>(
    work: (ctx: TransactionContext) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T>;
}
