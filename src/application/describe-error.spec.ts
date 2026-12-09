import { describeError } from './describe-error.js';

describe('describeError', () => {
  it('Error: nome e mensagem', () => {
    expect(describeError(new TypeError('quebrou'))).toBe('TypeError: quebrou');
  });

  it('texto: como veio', () => {
    expect(describeError('falhou')).toBe('falhou');
  });

  it('objeto simples: JSON', () => {
    expect(describeError({ codigo: 7 })).toBe('{"codigo":7}');
  });

  it.each([
    ['undefined', undefined, 'undefined'],
    ['null', null, 'null'],
    ['número', 42, '42'],
    ['booleano', false, 'false'],
    ['símbolo', Symbol('x'), 'Symbol(x)'],
    ['função', () => 1, '() => 1'],
  ])('valor sem texto próprio (%s) não lança', (_name, value, expected) => {
    expect(describeError(value)).toBe(expected);
  });

  it('objeto circular não lança', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() => describeError(circular)).not.toThrow();
    expect(describeError(circular)).toBe('[object Object]');
  });

  it('BigInt não lança', () => {
    expect(describeError(10n)).toBe('[object BigInt]');
  });

  it('limita o tamanho a 500 caracteres', () => {
    expect(describeError('x'.repeat(2_000))).toHaveLength(500);
    expect(describeError(new Error('y'.repeat(2_000)))).toHaveLength(500);
  });

  describe('privacidade', () => {
    const KEY = '35241112345678000195550010000001011000000017';
    const CNPJ = '12345678000195';

    it('não deixa a chave de acesso nem o CNPJ passarem', () => {
      const text = describeError(
        new Error(`falha na nota ${KEY} (emitente ${CNPJ})`),
      );

      expect(text).not.toContain(KEY);
      expect(text).not.toContain(CNPJ);
      expect(text).toContain('[chave-omitida]');
    });

    it('vale também para texto solto e para objetos', () => {
      expect(describeError(`chave ${KEY}`)).not.toContain(KEY);
      expect(describeError({ accessKey: KEY, cnpj: CNPJ })).not.toMatch(
        new RegExp(`${KEY}|${CNPJ}`),
      );
    });

    it('um erro do Prisma sai numa linha, sem caminho de arquivo nem trecho de código', () => {
      const prisma = new Error(
        [
          'Invalid `this.db.invoice.updateMany()` invocation in',
          '/app/dist/prisma-invoice.repository.js:45:45',
          '',
          '→ 45   const { count } = await this.db.invoice.updateMany(',
          'Database error. Code: `23514`. Message: `violates check constraint "zz"`',
        ].join('\n'),
      );
      prisma.name = 'PrismaClientKnownRequestError';

      const text = describeError(prisma);

      expect(text).not.toMatch(/\/app\/|\.js:\d+|→|\n/);
      expect(text).toContain('PrismaClientKnownRequestError');
      expect(text).toContain('Code: `23514`');
    });

    it('a redação acontece antes do corte de 500 caracteres (nada passa pela emenda)', () => {
      // A chave começa no caractere 490: um corte antes da redação deixaria 10 dígitos soltos.
      const text = describeError(`${'a'.repeat(490)}${KEY}`);

      expect(text).not.toMatch(/\d{10}/);
    });
  });
});
