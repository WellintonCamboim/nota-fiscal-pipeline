import { evaluateResult } from './evaluate-result.js';
import type { ProviderResult } from './evaluate-result.js';

const complete: ProviderResult = {
  cnpj: '12345678000195',
  amount: '1500.00',
  issueDate: '2024-11-20T14:30:00-03:00',
  cancelled: false,
};

describe('evaluateResult', () => {
  describe('aprovação (R2)', () => {
    it('aprova resultado completo e não cancelado', () => {
      const decision = evaluateResult(complete);
      expect(decision.status).toBe('APROVADA');
      if (decision.status !== 'APROVADA') return;
      expect(decision.data.cnpj).toBe('12345678000195');
      expect(decision.data.amount).toBe('1500.00');
      expect(decision.data.issueDate.toISOString()).toBe(
        '2024-11-20T17:30:00.000Z',
      );
    });

    it.each([['1'], ['0.01'], ['1500'], ['9999999999999.99']])(
      'aceita valor %s',
      (amount) => {
        expect(evaluateResult({ ...complete, amount }).status).toBe('APROVADA');
      },
    );

    it.each([['2024-11-20T14:30:00Z'], ['2024-11-20T14:30:00.123+00:00']])(
      'aceita data %s',
      (issueDate) => {
        expect(evaluateResult({ ...complete, issueDate }).status).toBe(
          'APROVADA',
        );
      },
    );
  });

  describe('rejeição (R3)', () => {
    it('rejeita nota cancelada e grava o motivo', () => {
      const decision = evaluateResult({ ...complete, cancelled: true });
      expect(decision).toMatchObject({
        status: 'REJEITADA',
        rejectionReason: 'Nota cancelada',
        reasons: [{ code: 'INVOICE_CANCELLED' }],
      });
    });

    it.each(['cnpj', 'amount', 'issueDate', 'cancelled'] as const)(
      "rejeita quando '%s' está ausente, apontando o campo",
      (field) => {
        const { [field]: _removed, ...rest } = complete;
        expect(evaluateResult(rest)).toMatchObject({
          status: 'REJEITADA',
          rejectionReason: `Payload incompleto: campo '${field}' ausente`,
          reasons: [{ code: 'FIELD_MISSING', field }],
        });
      },
    );

    it.each([[null], [''], ['   ']])('trata %j como ausente', (empty) => {
      expect(evaluateResult({ ...complete, cnpj: empty })).toMatchObject({
        status: 'REJEITADA',
        reasons: [{ code: 'FIELD_MISSING', field: 'cnpj' }],
      });
    });

    it.each([
      ['cnpj', '123'],
      ['cnpj', '1234567800019A'],
      ['cnpj', 12345678000195],
      ['amount', 'abc'],
      ['amount', '0'],
      ['amount', '0.00'],
      ['amount', '-10.00'],
      ['amount', '10.001'],
      ['amount', '1e3'],
      ['amount', 1500],
      ['issueDate', 'ontem'],
      ['issueDate', '2024-11-20'],
      ['issueDate', '2024-11-20T14:30:00'],
      ['issueDate', '2024-13-45T14:30:00Z'],
      ['issueDate', 1732123800000],
      ['cancelled', 'false'],
      ['cancelled', 0],
    ])("rejeita '%s' inválido (%j)", (field, value) => {
      expect(evaluateResult({ ...complete, [field]: value })).toMatchObject({
        status: 'REJEITADA',
        rejectionReason: `Campo '${field}' inválido`,
        reasons: [{ code: 'FIELD_INVALID', field }],
      });
    });

    it('rejeita resultado completamente vazio listando todos os campos', () => {
      const decision = evaluateResult({});
      expect(decision.status).toBe('REJEITADA');
      if (decision.status !== 'REJEITADA') return;
      expect(decision.reasons.map((r) => r.field)).toEqual([
        'cancelled',
        'cnpj',
        'amount',
        'issueDate',
      ]);
    });

    it('acumula todos os motivos aplicáveis (D11)', () => {
      const decision = evaluateResult({
        cnpj: '12345678000195',
        cancelled: true,
      });
      expect(decision).toMatchObject({
        status: 'REJEITADA',
        rejectionReason:
          "Nota cancelada; Payload incompleto: campo 'amount' ausente; Payload incompleto: campo 'issueDate' ausente",
      });
    });

    it('nunca presume cancelled=false (D4)', () => {
      const { cancelled: _cancelled, ...withoutCancelled } = complete;
      expect(evaluateResult(withoutCancelled).status).toBe('REJEITADA');
    });
  });
});
