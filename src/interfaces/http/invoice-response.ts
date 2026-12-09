import type { Invoice } from '../../domain/invoice.js';

export interface InvoiceResponse {
  id: string;
  accessKey: string;
  status: Invoice['status'];
  cnpj: string | null;
  amount: string | null;
  issueDate: string | null;
  cancelled: boolean | null;
  rejectionReason: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toInvoiceResponse(invoice: Invoice): InvoiceResponse {
  return {
    id: invoice.id,
    accessKey: invoice.accessKey,
    status: invoice.status,
    cnpj: invoice.cnpj,
    amount: invoice.amount,
    issueDate: invoice.issueDate?.toISOString() ?? null,
    cancelled: invoice.cancelled,
    rejectionReason: invoice.rejectionReason,
    approvedAt: invoice.approvedAt?.toISOString() ?? null,
    rejectedAt: invoice.rejectedAt?.toISOString() ?? null,
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString(),
  };
}
