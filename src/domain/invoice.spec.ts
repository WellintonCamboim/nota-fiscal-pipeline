import { Invoice, type InvoiceProps } from './invoice.js';

const NOW = new Date('2026-12-09T12:00:00.000Z');

const analysis = (overrides: Partial<InvoiceProps> = {}): Invoice =>
  new Invoice({
    id: '8a7e0000-0000-4000-8000-000000000001',
    accessKey: '35240000000000000000000000000000000000000077',
    status: 'ANALISE',
    cnpj: null,
    amount: null,
    issueDate: null,
    cancelled: null,
    rejectionReason: null,
    approvedAt: null,
    rejectedAt: null,
    createdAt: new Date('2026-12-09T10:00:00.000Z'),
    updatedAt: new Date('2026-12-09T10:00:00.000Z'),
    ...overrides,
  });

const complete = {
  cnpj: '12345678000195',
  amount: '1500.00',
  issueDate: '2024-11-20T14:30:00-03:00',
  cancelled: false,
};

describe('Invoice.apply', () => {
  it('aprova uma nota em análise com resultado completo e não cancelado', () => {
    const transition = analysis().apply(complete, NOW);

    expect(transition?.kind).toBe('approved');
    expect(transition?.invoice).toMatchObject({
      status: 'APROVADA',
      cnpj: '12345678000195',
      amount: '1500.00',
      cancelled: false,
      approvedAt: NOW,
      rejectedAt: null,
      rejectionReason: null,
    });
    expect(transition?.invoice.issueDate?.toISOString()).toBe(
      '2024-11-20T17:30:00.000Z',
    );
  });

  it('rejeita com o motivo quando o resultado vem cancelado', () => {
    const transition = analysis().apply({ ...complete, cancelled: true }, NOW);

    expect(transition?.kind).toBe('rejected');
    expect(transition?.invoice).toMatchObject({
      status: 'REJEITADA',
      rejectionReason: 'Nota cancelada',
      rejectedAt: NOW,
      approvedAt: null,
    });
  });

  it('rejeita quando o resultado vem incompleto, sem gravar dados do provedor', () => {
    const transition = analysis().apply({ ...complete, cnpj: undefined }, NOW);

    expect(transition?.kind).toBe('rejected');
    expect(transition?.invoice).toMatchObject({
      status: 'REJEITADA',
      rejectionReason: "Payload incompleto: campo 'cnpj' ausente",
      cnpj: null,
      amount: null,
    });
  });

  it('não altera a nota original (imutável)', () => {
    const original = analysis();
    original.apply(complete, NOW);

    expect(original.status).toBe('ANALISE');
    expect(original.approvedAt).toBeNull();
  });

  it.each([
    ['APROVADA', { status: 'APROVADA' as const, approvedAt: NOW }],
    [
      'REJEITADA',
      { status: 'REJEITADA' as const, rejectedAt: NOW, rejectionReason: 'x' },
    ],
  ])(
    'nota %s é final: qualquer resultado novo é ignorado (D3)',
    (_name, props) => {
      const decided = analysis(props);

      expect(decided.isDecided()).toBe(true);
      expect(decided.apply(complete, NOW)).toBeNull();
      expect(decided.apply({ ...complete, cancelled: true }, NOW)).toBeNull();
    },
  );

  it('nota em análise não está decidida', () => {
    expect(analysis().isDecided()).toBe(false);
  });
});
