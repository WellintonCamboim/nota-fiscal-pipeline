import { Invoice } from '../../domain/invoice.js';
import type { Invoice as InvoiceRow } from '../../generated/prisma/client.js';

/** Linha do banco para o modelo de domínio (o Decimal vira texto, D10). */
export function toDomainInvoice(row: InvoiceRow): Invoice {
  return new Invoice({
    id: row.id,
    accessKey: row.accessKey,
    status: row.status,
    cnpj: row.cnpj,
    amount: row.amount ? row.amount.toFixed(2) : null,
    issueDate: row.issueDate,
    cancelled: row.cancelled,
    rejectionReason: row.rejectionReason,
    approvedAt: row.approvedAt,
    rejectedAt: row.rejectedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
