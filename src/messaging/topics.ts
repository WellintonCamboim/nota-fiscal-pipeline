export const Topics = {
  ENRICHMENT_REQUESTED: 'invoice.enrichment.requested',
  ENRICHMENT_COMPLETED: 'invoice.enrichment.completed',
} as const;

export type Topic = (typeof Topics)[keyof typeof Topics];
