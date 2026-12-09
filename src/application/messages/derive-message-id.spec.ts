import { deriveMessageId, parseEnrichmentCompleted } from './contracts.js';

describe('deriveMessageId', () => {
  it('é determinístico', () => {
    expect(deriveMessageId('abc')).toBe(deriveMessageId('abc'));
  });

  it('muda com a entrada', () => {
    expect(deriveMessageId('abc')).not.toBe(deriveMessageId('abd'));
  });

  it('gera um UUID válido para o parser do envelope', () => {
    const messageId = deriveMessageId('qualquer coisa');
    expect(messageId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const parsed = parseEnrichmentCompleted({
      messageId,
      type: 'invoice.enrichment.completed',
      version: 1,
      data: { accessKey: 'x' },
    });
    expect(parsed.ok).toBe(true);
  });
});
