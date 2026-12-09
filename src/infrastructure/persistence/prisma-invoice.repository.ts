import { InvoiceRepository } from '../../application/ports/invoice.repository.js';
import type { Invoice } from '../../domain/invoice.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { toDomainInvoice } from './invoice.mapper.js';

/** Cliente Prisma comum ou o da transação em curso. */
export type Db = Prisma.TransactionClient;

export class PrismaInvoiceRepository extends InvoiceRepository {
  constructor(private readonly db: Db) {
    super();
  }

  async findById(id: string): Promise<Invoice | null> {
    const row = await this.db.invoice.findUnique({ where: { id } });
    return row ? toDomainInvoice(row) : null;
  }

  async findByAccessKey(accessKey: string): Promise<Invoice | null> {
    const row = await this.db.invoice.findUnique({ where: { accessKey } });
    return row ? toDomainInvoice(row) : null;
  }

  async insertIfAbsent(accessKey: string): Promise<Invoice | null> {
    const inserted = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO invoices (access_key)
      VALUES (${accessKey})
      ON CONFLICT (access_key) DO NOTHING
      RETURNING id`;
    if (inserted.length === 0) return null;
    return this.findById(inserted[0].id) as Promise<Invoice>;
  }

  async lockByAccessKey(accessKey: string): Promise<Invoice | null> {
    const locked = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM invoices
      WHERE access_key = ${accessKey}
      FOR UPDATE`;
    if (locked.length === 0) return null;
    return this.findById(locked[0].id);
  }

  async saveDecision(invoice: Invoice): Promise<void> {
    // O filtro por status é um cinto a mais além do lock: nunca sobrescreve decisão.
    const { count } = await this.db.invoice.updateMany({
      where: { id: invoice.id, status: 'ANALISE' },
      data: {
        status: invoice.status,
        cnpj: invoice.cnpj,
        amount: invoice.amount,
        issueDate: invoice.issueDate,
        cancelled: invoice.cancelled,
        rejectionReason: invoice.rejectionReason,
        approvedAt: invoice.approvedAt,
        rejectedAt: invoice.rejectedAt,
      },
    });
    if (count !== 1) {
      throw new Error(`Nota ${invoice.id} não estava mais em análise`);
    }
  }
}
