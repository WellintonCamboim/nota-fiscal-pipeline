import { chaveComBase, gerarChave } from '../../test/helpers/chave.js';
import {
  calcularDigitoVerificador,
  validarChaveAcesso,
} from './chave-acesso.js';

// Exemplo do leiaute da NF-e: base de 43 dígitos com DV 3.
const BASE_REAL = '3508059999909091027055001000000001518005127';
const CHAVE_REAL = `${BASE_REAL}3`;

// O dígito mais à direita da base tem peso 2. Com os demais dígitos zerados,
// a soma é 2 * dígito, o que permite montar cada caso de resto de propósito.
const base = (ultimoDigito: number): string =>
  `${'0'.repeat(42)}${ultimoDigito}`;

describe('calcularDigitoVerificador', () => {
  it('calcula o DV de uma chave real', () => {
    expect(calcularDigitoVerificador(BASE_REAL)).toBe(3);
  });

  it('resto 0 resulta em DV 0 (soma 0)', () => {
    expect(calcularDigitoVerificador(base(0))).toBe(0);
  });

  it('resto 1 resulta em DV 0 (soma 12)', () => {
    expect(calcularDigitoVerificador(base(6))).toBe(0);
  });

  it('resto 10 resulta em DV 1 (soma 10)', () => {
    expect(calcularDigitoVerificador(base(5))).toBe(1);
  });

  it('demais restos resultam em 11 - resto (soma 2 → DV 9)', () => {
    expect(calcularDigitoVerificador(base(1))).toBe(9);
  });

  it('reinicia os pesos em 2 depois do 9', () => {
    // 8ª posição da direita tem peso 9; a 9ª volta ao peso 2.
    const pesoNove = `${'0'.repeat(35)}1${'0'.repeat(7)}`; // soma 9 → resto 9 → DV 2
    const pesoDois = `${'0'.repeat(34)}1${'0'.repeat(8)}`; // soma 2 → resto 2 → DV 9
    expect(calcularDigitoVerificador(pesoNove)).toBe(2);
    expect(calcularDigitoVerificador(pesoDois)).toBe(9);
  });
});

describe('validarChaveAcesso', () => {
  it('aceita uma chave real', () => {
    expect(validarChaveAcesso(CHAVE_REAL)).toEqual({
      valida: true,
      chave: CHAVE_REAL,
    });
  });

  it.each([
    ['resto 0', base(0)],
    ['resto 1', base(6)],
  ])('aceita chave cujo DV é 0 (%s)', (_nome, b) => {
    const chave = chaveComBase(b);
    expect(chave.endsWith('0')).toBe(true);
    expect(validarChaveAcesso(chave).valida).toBe(true);
  });

  it('aceita chaves geradas pelo helper de teste', () => {
    for (const n of [1, 2, 99, 123456]) {
      expect(validarChaveAcesso(gerarChave(n)).valida).toBe(true);
    }
  });

  it('rejeita DV incorreto', () => {
    const errada = `${BASE_REAL}4`;
    expect(validarChaveAcesso(errada)).toEqual({
      valida: false,
      codigo: 'chave_dv_invalido',
    });
  });

  it.each([
    ['curta', CHAVE_REAL.slice(0, 43)],
    ['longa', `${CHAVE_REAL}0`],
    ['vazia de 40 dígitos', '1'.repeat(40)],
  ])('rejeita comprimento inválido (%s)', (_nome, chave) => {
    expect(validarChaveAcesso(chave)).toEqual({
      valida: false,
      codigo: 'chave_comprimento_invalido',
    });
  });

  it.each([
    ['letra', `${BASE_REAL}A`],
    ['espaço', ` ${CHAVE_REAL.slice(1)}`],
    ['hífen', `${BASE_REAL.slice(0, 20)}-${CHAVE_REAL.slice(21)}`],
  ])('rejeita caractere não numérico (%s)', (_nome, chave) => {
    expect(chave).toHaveLength(44);
    expect(validarChaveAcesso(chave)).toEqual({
      valida: false,
      codigo: 'chave_nao_numerica',
    });
  });

  it.each([[undefined], [null], [''], [123], [{}]])(
    'rejeita valor ausente ou de tipo errado (%j)',
    (valor) => {
      expect(validarChaveAcesso(valor)).toEqual({
        valida: false,
        codigo: 'chave_ausente',
      });
    },
  );
});
