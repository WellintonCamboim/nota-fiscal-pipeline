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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mensagem de volta já validada quanto ao envelope; os dados seguem não confiáveis. */
export interface ParsedEnrichmentCompleted {
  messageId: string;
  accessKey: string;
  /** cnpj, amount, issueDate e cancelled como vieram; quem decide é o domínio. */
  result: {
    cnpj?: unknown;
    amount?: unknown;
    issueDate?: unknown;
    cancelled?: unknown;
  };
}

export type ParseResult =
  | { ok: true; message: ParsedEnrichmentCompleted }
  | { ok: false; reason: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Valida só o ENVELOPE da mensagem de volta (D4): sem messageId não há como
 * deduplicar e sem accessKey não há a quem aplicar. Isso é mensagem malformada,
 * diferente de resultado incompleto, que o domínio rejeita.
 */
export function parseEnrichmentCompleted(raw: unknown): ParseResult {
  if (!isObject(raw)) {
    return { ok: false, reason: 'Mensagem não é um objeto' };
  }
  if (typeof raw.messageId !== 'string' || !UUID.test(raw.messageId)) {
    return { ok: false, reason: "Campo 'messageId' ausente ou não é UUID" };
  }
  if (raw.type !== Topics.ENRICHMENT_COMPLETED) {
    return { ok: false, reason: `Tipo inesperado: ${String(raw.type)}` };
  }
  if (raw.version !== 1) {
    return {
      ok: false,
      reason: `Versão não suportada: ${String(raw.version)}`,
    };
  }
  if (!isObject(raw.data)) {
    return { ok: false, reason: "Campo 'data' ausente" };
  }
  const { accessKey, cnpj, amount, issueDate, cancelled } = raw.data;
  if (typeof accessKey !== 'string' || accessKey.length === 0) {
    return { ok: false, reason: "Campo 'data.accessKey' ausente" };
  }
  return {
    ok: true,
    message: {
      messageId: raw.messageId,
      accessKey,
      result: { cnpj, amount, issueDate, cancelled },
    },
  };
}
