import { realisticAccessKey } from '../../test/helpers/access-key.js';
import { resultFor, scenarioFor } from './scenarios.js';

describe('scenarioFor', () => {
  it.each([
    [0, 'approved'],
    [1, 'approved'],
    [5, 'approved'],
    [6, 'approved_twice'],
    [7, 'cancelled'],
    [8, 'incomplete'],
    [9, 'silent'],
  ] as const)('dígito %i → %s', (digit, expected) => {
    expect(scenarioFor(realisticAccessKey(digit))).toBe(expected);
  });
});

describe('resultFor', () => {
  const key = realisticAccessKey(1, 4321);

  it('deriva CNPJ, valor e data da própria chave', () => {
    expect(resultFor(key, 'approved')).toEqual({
      accessKey: key,
      cnpj: '12345678000195',
      amount: '44.21',
      issueDate: '2024-11-15T12:00:00-03:00',
      cancelled: false,
    });
  });

  it('é determinístico: a mesma chave dá sempre o mesmo resultado', () => {
    expect(resultFor(key, 'approved')).toEqual(resultFor(key, 'approved'));
  });

  it('cancelada marca cancelled = true', () => {
    expect(resultFor(key, 'cancelled').cancelled).toBe(true);
  });

  it('incompleta omite o CNPJ', () => {
    const result = resultFor(key, 'incomplete');
    expect(result).not.toHaveProperty('cnpj');
    expect(result.amount).toBeDefined();
  });

  it('mês inválido na chave cai numa data padrão', () => {
    const odd = `3524${'0'.repeat(40)}`;
    expect(resultFor(odd, 'approved').issueDate).toBe(
      '2024-01-15T12:00:00-03:00',
    );
  });
});
