import { randomUUID } from 'node:crypto';
import {
  parseEnrichmentCompleted,
  parseEnrichmentRequested,
} from './contracts.js';

const valid = () => ({
  messageId: randomUUID(),
  type: 'invoice.enrichment.completed',
  version: 1,
  occurredAt: '2026-12-09T10:00:00.000Z',
  data: {
    accessKey: '35240000000000000000000000000000000000000077',
    cnpj: '12345678000195',
    amount: '1500.00',
    issueDate: '2024-11-20T14:30:00-03:00',
    cancelled: false,
  },
});

describe('parseEnrichmentCompleted', () => {
  it('aceita um envelope válido e repassa os dados sem interpretá-los', () => {
    const raw = valid();
    expect(parseEnrichmentCompleted(raw)).toEqual({
      ok: true,
      message: {
        messageId: raw.messageId,
        accessKey: raw.data.accessKey,
        result: {
          cnpj: '12345678000195',
          amount: '1500.00',
          issueDate: '2024-11-20T14:30:00-03:00',
          cancelled: false,
        },
      },
    });
  });

  it('dados ausentes ou inválidos NÃO tornam a mensagem malformada (isso é rejeição do domínio)', () => {
    const raw = valid();
    raw.data = { accessKey: raw.data.accessKey } as typeof raw.data;
    const parsed = parseEnrichmentCompleted(raw);
    expect(parsed.ok).toBe(true);
  });

  it.each([
    ['null', null],
    ['string', 'olá'],
    ['array', []],
    ['sem messageId', { ...valid(), messageId: undefined }],
    ['messageId que não é UUID', { ...valid(), messageId: 'abc' }],
    ['messageId numérico', { ...valid(), messageId: 123 }],
    ['tipo errado', { ...valid(), type: 'invoice.enrichment.requested' }],
    ['versão desconhecida', { ...valid(), version: 2 }],
    ['sem data', { ...valid(), data: undefined }],
    ['data que não é objeto', { ...valid(), data: 'x' }],
    ['sem accessKey', { ...valid(), data: { cnpj: '12345678000195' } }],
    ['accessKey vazia', { ...valid(), data: { accessKey: '' } }],
    ['accessKey numérica', { ...valid(), data: { accessKey: 123 } }],
  ])('rejeita envelope malformado (%s)', (_name, raw) => {
    const parsed = parseEnrichmentCompleted(raw);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toEqual(expect.any(String));
  });
});

describe('parseEnrichmentRequested', () => {
  const request = () => ({
    messageId: randomUUID(),
    type: 'invoice.enrichment.requested',
    version: 1,
    occurredAt: '2026-12-09T10:00:00.000Z',
    data: {
      invoiceId: randomUUID(),
      accessKey: '35240000000000000000000000000000000000000077',
    },
  });

  it('aceita a mensagem de ida (id da nota + chave)', () => {
    const raw = request();
    expect(parseEnrichmentRequested(raw)).toEqual({
      ok: true,
      message: {
        messageId: raw.messageId,
        invoiceId: raw.data.invoiceId,
        accessKey: raw.data.accessKey,
      },
    });
  });

  it.each([
    ['null', null],
    ['sem messageId', { ...request(), messageId: undefined }],
    ['tipo errado', { ...request(), type: 'invoice.enrichment.completed' }],
    ['versão desconhecida', { ...request(), version: 2 }],
    ['sem data', { ...request(), data: undefined }],
    ['sem invoiceId', { ...request(), data: { accessKey: '1'.repeat(44) } }],
    [
      'chave curta',
      { ...request(), data: { invoiceId: 'x', accessKey: '123' } },
    ],
  ])('rejeita (%s)', (_name, raw) => {
    expect(parseEnrichmentRequested(raw).ok).toBe(false);
  });
});

describe('motivos de mensagens malformadas: curtos e sem dados', () => {
  const KEY = '35241112345678000195550010000001011000000017';

  it.each([
    [
      'type',
      {
        messageId: randomUUID(),
        type: `${KEY}${'x'.repeat(5_000)}`,
        version: 1,
        data: {},
      },
    ],
    [
      'version',
      {
        messageId: randomUUID(),
        type: 'invoice.enrichment.completed',
        version: `${KEY}\n${'y'.repeat(5_000)}`,
        data: {},
      },
    ],
  ])(
    'um %s enorme e com a chave dentro não vaza nem estoura o motivo',
    (_name, raw) => {
      const parsed = parseEnrichmentCompleted(raw);

      expect(parsed.ok).toBe(false);
      if (parsed.ok) return;
      expect(parsed.reason.length).toBeLessThan(120);
      expect(parsed.reason).not.toContain(KEY);
      expect(parsed.reason).not.toMatch(/[\n]/);
    },
  );

  it('o mesmo vale para a mensagem de ida, do lado do provedor', () => {
    const parsed = parseEnrichmentRequested({
      messageId: randomUUID(),
      type: `${KEY}${'x'.repeat(5_000)}`,
      version: 1,
    });

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason.length).toBeLessThan(120);
    expect(parsed.reason).not.toContain(KEY);
  });
});
