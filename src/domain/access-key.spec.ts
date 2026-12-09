import {
  accessKeyFromBase,
  generateAccessKey,
} from '../../test/helpers/access-key.js';
import { calculateCheckDigit, validateAccessKey } from './access-key.js';

// Exemplo do leiaute da NF-e: base de 43 dígitos com DV 3.
const REAL_BASE = '3508059999909091027055001000000001518005127';
const REAL_KEY = `${REAL_BASE}3`;

// O dígito mais à direita da base tem peso 2. Com os demais dígitos zerados,
// a soma é 2 * dígito, o que permite montar cada caso de resto de propósito.
const base = (lastDigit: number): string => `${'0'.repeat(42)}${lastDigit}`;

describe('calculateCheckDigit', () => {
  it('calcula o DV de uma chave real', () => {
    expect(calculateCheckDigit(REAL_BASE)).toBe(3);
  });

  it('resto 0 resulta em DV 0 (soma 0)', () => {
    expect(calculateCheckDigit(base(0))).toBe(0);
  });

  it('resto 1 resulta em DV 0 (soma 12)', () => {
    expect(calculateCheckDigit(base(6))).toBe(0);
  });

  it('resto 10 resulta em DV 1 (soma 10)', () => {
    expect(calculateCheckDigit(base(5))).toBe(1);
  });

  it('demais restos resultam em 11 - resto (soma 2 → DV 9)', () => {
    expect(calculateCheckDigit(base(1))).toBe(9);
  });

  it('reinicia os pesos em 2 depois do 9', () => {
    // 8ª posição da direita tem peso 9; a 9ª volta ao peso 2.
    const weightNine = `${'0'.repeat(35)}1${'0'.repeat(7)}`; // soma 9 → resto 9 → DV 2
    const weightTwo = `${'0'.repeat(34)}1${'0'.repeat(8)}`; // soma 2 → resto 2 → DV 9
    expect(calculateCheckDigit(weightNine)).toBe(2);
    expect(calculateCheckDigit(weightTwo)).toBe(9);
  });
});

describe('validateAccessKey', () => {
  it('aceita uma chave real', () => {
    expect(validateAccessKey(REAL_KEY)).toEqual({
      valid: true,
      accessKey: REAL_KEY,
    });
  });

  it.each([
    ['resto 0', base(0)],
    ['resto 1', base(6)],
  ])('aceita chave cujo DV é 0 (%s)', (_name, b) => {
    const key = accessKeyFromBase(b);
    expect(key.endsWith('0')).toBe(true);
    expect(validateAccessKey(key).valid).toBe(true);
  });

  it('aceita chaves geradas pelo helper de teste', () => {
    for (const n of [1, 2, 99, 123456]) {
      expect(validateAccessKey(generateAccessKey(n)).valid).toBe(true);
    }
  });

  it('rejeita DV incorreto', () => {
    const wrong = `${REAL_BASE}4`;
    expect(validateAccessKey(wrong)).toEqual({
      valid: false,
      code: 'access_key_invalid_check_digit',
    });
  });

  it.each([
    ['curta', REAL_KEY.slice(0, 43)],
    ['longa', `${REAL_KEY}0`],
    ['vazia de 40 dígitos', '1'.repeat(40)],
  ])('rejeita comprimento inválido (%s)', (_name, key) => {
    expect(validateAccessKey(key)).toEqual({
      valid: false,
      code: 'access_key_invalid_length',
    });
  });

  it.each([
    ['letra', `${REAL_BASE}A`],
    ['espaço', ` ${REAL_KEY.slice(1)}`],
    ['hífen', `${REAL_BASE.slice(0, 20)}-${REAL_KEY.slice(21)}`],
  ])('rejeita caractere não numérico (%s)', (_name, key) => {
    expect(key).toHaveLength(44);
    expect(validateAccessKey(key)).toEqual({
      valid: false,
      code: 'access_key_not_numeric',
    });
  });

  it.each([[undefined], [null], [''], [123], [{}]])(
    'rejeita valor ausente ou de tipo errado (%j)',
    (value) => {
      expect(validateAccessKey(value)).toEqual({
        valid: false,
        code: 'access_key_missing',
      });
    },
  );
});
