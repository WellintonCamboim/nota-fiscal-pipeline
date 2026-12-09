// Os valores ficam em português porque o enunciado os define.
export const InvoiceStatus = {
  ANALISE: 'ANALISE',
  APROVADA: 'APROVADA',
  REJEITADA: 'REJEITADA',
} as const;

export type InvoiceStatus = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];
