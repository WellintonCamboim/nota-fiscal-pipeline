import { InvoiceStatus } from './invoice-status.js';

export type ReasonCode =
  'INVOICE_CANCELLED' | 'FIELD_MISSING' | 'FIELD_INVALID';

export interface Reason {
  code: ReasonCode;
  field?: string;
  /** Texto para humanos, gravado no motivo de rejeição. */
  description: string;
}

/** Dados da mensagem de volta, ainda não confiáveis (vêm de fora do processo). */
export interface ProviderResult {
  cnpj?: unknown;
  amount?: unknown;
  issueDate?: unknown;
  cancelled?: unknown;
}

export interface EnrichedData {
  cnpj: string;
  amount: string;
  issueDate: Date;
}

export type Decision =
  | { status: typeof InvoiceStatus.APROVADA; data: EnrichedData }
  | {
      status: typeof InvoiceStatus.REJEITADA;
      reasons: Reason[];
      rejectionReason: string;
    };

const CNPJ = /^\d{14}$/;
// numeric(15,2): até 13 dígitos inteiros e 2 decimais.
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const isMissing = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && value.trim() === '');

const missing = (field: string): Reason => ({
  code: 'FIELD_MISSING',
  field,
  description: `Payload incompleto: campo '${field}' ausente`,
});

const invalid = (field: string): Reason => ({
  code: 'FIELD_INVALID',
  field,
  description: `Campo '${field}' inválido`,
});

/**
 * Decide o destino da nota a partir do resultado do provedor (R2 e R3).
 * Função pura. Acumula todos os motivos aplicáveis (D11).
 * `cancelled` ausente rejeita: nunca se presume "não cancelada" (D4).
 */
export function evaluateResult(result: ProviderResult): Decision {
  const reasons: Reason[] = [];

  if (isMissing(result.cancelled)) {
    reasons.push(missing('cancelled'));
  } else if (typeof result.cancelled !== 'boolean') {
    reasons.push(invalid('cancelled'));
  } else if (result.cancelled) {
    reasons.push({ code: 'INVOICE_CANCELLED', description: 'Nota cancelada' });
  }

  let cnpj = '';
  if (isMissing(result.cnpj)) {
    reasons.push(missing('cnpj'));
  } else if (typeof result.cnpj !== 'string' || !CNPJ.test(result.cnpj)) {
    reasons.push(invalid('cnpj'));
  } else {
    cnpj = result.cnpj;
  }

  let amount = '';
  if (isMissing(result.amount)) {
    reasons.push(missing('amount'));
  } else if (
    typeof result.amount !== 'string' ||
    !AMOUNT.test(result.amount) ||
    Number(result.amount) <= 0
  ) {
    reasons.push(invalid('amount'));
  } else {
    amount = result.amount;
  }

  let issueDate = new Date(NaN);
  if (isMissing(result.issueDate)) {
    reasons.push(missing('issueDate'));
  } else if (
    typeof result.issueDate !== 'string' ||
    !ISO_DATE.test(result.issueDate) ||
    Number.isNaN((issueDate = new Date(result.issueDate)).getTime())
  ) {
    reasons.push(invalid('issueDate'));
  }

  if (reasons.length > 0) {
    return {
      status: InvoiceStatus.REJEITADA,
      reasons,
      rejectionReason: reasons.map((r) => r.description).join('; '),
    };
  }

  return {
    status: InvoiceStatus.APROVADA,
    data: { cnpj, amount, issueDate },
  };
}
