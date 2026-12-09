import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Invoice } from '../generated/prisma/client.js';
import { buildEnrichmentRequested } from '../messaging/contracts.js';
import { Topics } from '../messaging/topics.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface CreateInvoiceResult {
  invoice: Invoice;
  /** false quando a chave já existia (retry do cliente). */
  created: boolean;
}

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Cria a nota em ANALISE e grava a mensagem de ida no outbox, na mesma
   * transação (R1, R7). A chave é idempotente (R5): o INSERT ... ON CONFLICT
   * DO NOTHING decide no banco, num único round-trip, quem cria. No retry não
   * há linha nova, então nenhuma mensagem de ida é gravada (D2).
   * Nada é publicado nem aprovado aqui: o request não fala com o provedor.
   */
  async create(accessKey: string): Promise<CreateInvoiceResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO invoices (access_key)
        VALUES (${accessKey})
        ON CONFLICT (access_key) DO NOTHING
        RETURNING id`;

      if (inserted.length === 0) {
        const existing = await tx.invoice.findUniqueOrThrow({
          where: { accessKey },
        });
        return { invoice: existing, created: false };
      }

      const invoice = await tx.invoice.findUniqueOrThrow({
        where: { id: inserted[0].id },
      });
      const message = buildEnrichmentRequested({
        invoiceId: invoice.id,
        accessKey: invoice.accessKey,
      });
      await tx.outbox.create({
        data: {
          id: message.messageId,
          invoiceId: invoice.id,
          topic: Topics.ENRICHMENT_REQUESTED,
          payload: message as unknown as object,
        },
      });
      return { invoice, created: true };
    });

    this.logger.log({
      event: result.created ? 'invoice.created' : 'invoice.post.idempotent_hit',
      invoiceId: result.invoice.id,
    });
    return result;
  }

  async findById(id: string): Promise<Invoice> {
    const invoice = await this.prisma.invoice.findUnique({ where: { id } });
    if (!invoice) {
      throw new NotFoundException({
        code: 'invoice_not_found',
        message: 'Nota não encontrada',
      });
    }
    return invoice;
  }
}
