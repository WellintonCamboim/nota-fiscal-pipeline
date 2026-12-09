// Os valores ficam em português porque o enunciado os define.
export const InvoiceStatus = {
  ANALISE: 'ANALISE',
  APROVADA: 'APROVADA',
  REJEITADA: 'REJEITADA',
} as const;

export type InvoiceStatus = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];

/** ANALISE é o único estado de origem; APROVADA e REJEITADA são finais (D3). */
export function isFinalStatus(status: InvoiceStatus): boolean {
  return status !== InvoiceStatus.ANALISE;
}
