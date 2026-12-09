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
});
