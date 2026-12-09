import { createHash, randomUUID } from 'node:crypto';
import { safeExcerpt } from '../redact.js';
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

export function buildEnrichmentCompleted(
  data: EnrichmentCompleted['data'],
  messageId: string = randomUUID(),
  now: Date = new Date(),
): EnrichmentCompleted {
  return {
    messageId,
    type: Topics.ENRICHMENT_COMPLETED,
    version: 1,
    occurredAt: now.toISOString(),
    data,
  };
}

/**
 * UUID derivado de um texto, sempre o mesmo para a mesma entrada. Serve a quem
 * responde: se a mesma requisição for entregue de novo, a resposta leva o mesmo
 * messageId e o consumidor a descarta como duplicata (R6).
 */
export function deriveMessageId(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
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
    return { ok: false, reason: `Tipo inesperado: ${safeExcerpt(raw.type)}` };
  }
  if (raw.version !== 1) {
    return {
      ok: false,
      reason: `Versão não suportada: ${safeExcerpt(raw.version)}`,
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

export interface ParsedEnrichmentRequested {
  messageId: string;
  invoiceId: string;
  accessKey: string;
}

export type ParseRequestResult =
  | { ok: true; message: ParsedEnrichmentRequested }
  | { ok: false; reason: string };

/** Valida a mensagem de ida do ponto de vista de quem a recebe (o provedor). */
export function parseEnrichmentRequested(raw: unknown): ParseRequestResult {
  if (!isObject(raw)) return { ok: false, reason: 'Mensagem não é um objeto' };
  if (typeof raw.messageId !== 'string' || !UUID.test(raw.messageId)) {
    return { ok: false, reason: "Campo 'messageId' ausente ou não é UUID" };
  }
  if (raw.type !== Topics.ENRICHMENT_REQUESTED) {
    return { ok: false, reason: `Tipo inesperado: ${safeExcerpt(raw.type)}` };
  }
  if (raw.version !== 1) {
    return {
      ok: false,
      reason: `Versão não suportada: ${safeExcerpt(raw.version)}`,
    };
  }
  if (!isObject(raw.data)) return { ok: false, reason: "Campo 'data' ausente" };
  const { invoiceId, accessKey } = raw.data;
  if (typeof invoiceId !== 'string' || invoiceId.length === 0) {
    return { ok: false, reason: "Campo 'data.invoiceId' ausente" };
  }
  if (typeof accessKey !== 'string' || !/^\d{44}$/.test(accessKey)) {
    return { ok: false, reason: "Campo 'data.accessKey' ausente ou inválido" };
  }
  return {
    ok: true,
    message: { messageId: raw.messageId, invoiceId, accessKey },
  };
}
