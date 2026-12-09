import { Injectable } from '@nestjs/common';
import {
  type TransactionContext,
  UnitOfWork,
} from '../../application/ports/unit-of-work.js';
import { PrismaInvoiceRepository } from './prisma-invoice.repository.js';
import { PrismaOutboxRepository } from './prisma-outbox.repository.js';
import { PrismaProcessedMessageRepository } from './prisma-processed-message.repository.js';
import { PrismaService } from './prisma.service.js';

@Injectable()
export class PrismaUnitOfWork extends UnitOfWork {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  run<T>(
    work: (ctx: TransactionContext) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    return this.prisma.$transaction(
      (tx) =>
        work({
          invoices: new PrismaInvoiceRepository(tx),
          outbox: new PrismaOutboxRepository(tx),
          processedMessages: new PrismaProcessedMessageRepository(tx),
        }),
      options?.timeoutMs ? { timeout: options.timeoutMs } : undefined,
    );
  }
}
