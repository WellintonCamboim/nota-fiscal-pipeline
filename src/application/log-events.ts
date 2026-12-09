/**
 * Catálogo dos eventos de log da aplicação (um por linha de JSON, em `message.event`).
 * É a fonte única: o README documenta exatamente estes nomes, e um teste falha se divergirem.
 * Além destes, cada worker emite `<worker>.failed` quando uma rodada lança um erro
 * (`outbox-relay`, `result-consumer`, `simulated-provider`).
 */
export const LogEvents = {
  INVOICE_CREATED: 'invoice.created',
  INVOICE_POST_IDEMPOTENT_HIT: 'invoice.post.idempotent_hit',
  INVOICE_APPROVED: 'invoice.approved',
  INVOICE_REJECTED: 'invoice.rejected',
  INVOICE_RESULT_DUPLICATE: 'invoice.result.duplicate',
  INVOICE_RESULT_ALREADY_DECIDED: 'invoice.result.already_decided',
  INVOICE_RESULT_UNKNOWN_KEY: 'invoice.result.unknown_key',
  INVOICE_RESULT_MALFORMED: 'invoice.result.malformed',
  INVOICE_RESULT_PROCESSING_FAILED: 'invoice.result.processing_failed',
  OUTBOX_PUBLISH_FAILED: 'outbox.publish_failed',
  PROVIDER_REPLIED: 'provider.replied',
  PROVIDER_REQUEST_IGNORED: 'provider.request.ignored',
  PROVIDER_REQUEST_MALFORMED: 'provider.request.malformed',
  PROVIDER_REQUEST_FAILED: 'provider.request.failed',
  HTTP_UNHANDLED_ERROR: 'http.unhandled_error',
  HEALTH_DATABASE_UNREACHABLE: 'health.database_unreachable',
} as const;
