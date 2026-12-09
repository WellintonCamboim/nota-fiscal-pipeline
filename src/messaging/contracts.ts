import { randomUUID } from 'node:crypto';
import { Topics } from './topics.js';

/** Envelope comum às duas mensagens. `messageId` é a chave de idempotência do consumidor. */
export interface MessageEnvelope<TType extends string, TData> {
  messageId: string;
  type: TType;
  version: 1;
  occurredAt: string;
  data: TData;
}

/** Mensagem de ida: pede ao provedor o enriquecimento da nota. */
export type EnrichmentRequested = MessageEnvelope<
  typeof Topics.ENRICHMENT_REQUESTED,
  { invoiceId: string; accessKey: string }
>;

/**
 * Mensagem de volta: resultado do provedor. Os campos de dados vêm de fora do
 * processo e podem faltar; a decisão sobre isso é do domínio (evaluateResult).
 */
export type EnrichmentCompleted = MessageEnvelope<
  typeof Topics.ENRICHMENT_COMPLETED,
  {
    accessKey: string;
    cnpj?: string | null;
    amount?: string | null;
    issueDate?: string | null;
    cancelled?: boolean | null;
  }
>;

export function buildEnrichmentRequested(
  data: EnrichmentRequested['data'],
  now: Date = new Date(),
): EnrichmentRequested {
  return {
    messageId: randomUUID(),
    type: Topics.ENRICHMENT_REQUESTED,
    version: 1,
    occurredAt: now.toISOString(),
    data,
  };
}
