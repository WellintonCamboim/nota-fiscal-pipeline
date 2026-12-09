export const StatusNota = {
  ANALISE: 'ANALISE',
  APROVADA: 'APROVADA',
  REJEITADA: 'REJEITADA',
} as const;

export type StatusNota = (typeof StatusNota)[keyof typeof StatusNota];

/** ANALISE é o único estado de origem; APROVADA e REJEITADA são finais (D3). */
export function estadoFinal(status: StatusNota): boolean {
  return status !== StatusNota.ANALISE;
}
