import {
  compactErrorText,
  maskAccessKey,
  redactSensitive,
  safeExcerpt,
} from './redact.js';

// Chave de 44 dígitos; os dígitos 7 a 20 são o CNPJ do emitente (12345678000195).
const KEY = '35241112345678000195550010000001011000000017';
const CNPJ = '12345678000195';

describe('redactSensitive', () => {
  it('troca a chave de acesso e o CNPJ onde aparecerem', () => {
    const text = `falha ao gravar a nota ${KEY} do emitente ${CNPJ}`;

    const result = redactSensitive(text);

    expect(result).toBe(
      'falha ao gravar a nota [chave-omitida] do emitente [cnpj-omitido]',
    );
    expect(result).not.toContain(KEY);
    expect(result).not.toContain(CNPJ);
  });

  it('não confunde com outros números: UUID, timestamp e contagens ficam', () => {
    const text =
      'nota 0e88d8e8-783b-471e-bda1-18f4e73d0a78 em 1796830958277 (3 tentativas, 150 ms)';

    expect(redactSensitive(text)).toBe(text);
  });

  it('só casa números do tamanho exato (43 e 45 dígitos não são chave)', () => {
    expect(redactSensitive('1'.repeat(43))).toBe('1'.repeat(43));
    expect(redactSensitive('1'.repeat(45))).toBe('1'.repeat(45));
  });

  it('oculta a linha inteira que o PostgreSQL anexa a uma restrição violada', () => {
    const text =
      'new row for relation "invoices" violates check constraint "x"\n' +
      `DETAIL: Failing row contains (a0b1, ${KEY}, APROVADA, ${CNPJ}, 1500.00, 2024-11-20 17:30:00+00, f, null).\n` +
      'CONTEXT: outra coisa';

    const result = redactSensitive(text);

    expect(result).toContain('Failing row contains ([omitido])');
    expect(result).not.toMatch(/1500\.00|APROVADA|2024-11-20/);
    expect(result).toContain('CONTEXT: outra coisa'); // só a linha sensível some
  });

  it('oculta o valor de uma chave duplicada', () => {
    const result = redactSensitive(
      `duplicate key value\nDETAIL: Key (access_key)=(${KEY}) already exists.`,
    );

    expect(result).toContain('Key ([omitido])');
    expect(result).not.toContain(KEY);
  });

  it('é idempotente: redigir de novo não muda nada', () => {
    const once = redactSensitive(`a ${KEY} b ${CNPJ} c`);

    expect(redactSensitive(once)).toBe(once);
  });
});

describe('compactErrorText', () => {
  const PRISMA = [
    'Invalid `this.db.invoice.updateMany()` invocation in',
    '/app/dist/infrastructure/persistence/prisma-invoice.repository.js:45:45',
    '',
    '  42 ',
    '  43 async saveDecision(invoice) {',
    '→ 45   const { count } = await this.db.invoice.updateMany(',
    'Database error. Code: `23514`. Message: `violates check constraint "zz"`',
  ].join('\n');

  it('tira o trecho de código e o caminho do arquivo, e deixa numa linha só', () => {
    const result = compactErrorText(PRISMA);

    expect(result).not.toMatch(
      /\/app\/|\.js:\d+|→|saveDecision|updateMany\(\n/,
    );
    expect(result).not.toContain('\n');
    expect(result).toContain('Database error. Code: `23514`');
    expect(result).toContain('violates check constraint "zz"');
    expect(result).toContain('[arquivo]');
  });

  it.each([
    ['/home/dev/projeto/src/a.ts:10:5', '[arquivo]'],
    ['C:\\proj\\src\\b.js:3', '[arquivo]'],
    ['em /usr/lib/node_modules/x/index.mjs', 'em [arquivo]'],
  ])('caminho %s', (input, expected) => {
    expect(compactErrorText(input)).toBe(expected);
  });

  it('não mexe numa mensagem simples', () => {
    expect(compactErrorText('Error: banco fora do ar')).toBe(
      'Error: banco fora do ar',
    );
  });
});

describe('maskAccessKey', () => {
  it('mostra só os 8 últimos dígitos, que não incluem o CNPJ', () => {
    const masked = maskAccessKey(KEY);

    expect(masked).toBe('…00000017');
    expect(masked).not.toContain(CNPJ);
    expect(KEY.slice(6, 20)).toBe(CNPJ); // o CNPJ está nas posições 7 a 20…
    expect(KEY.slice(-8)).not.toContain(CNPJ.slice(0, 4)); // …longe dos 8 últimos
  });

  it('um valor curto demais não é devolvido', () => {
    expect(maskAccessKey('123')).toBe('[inválida]');
    expect(maskAccessKey('')).toBe('[inválida]');
  });
});

describe('safeExcerpt', () => {
  it('limita o tamanho, tira dados e troca caracteres de controle', () => {
    const result = safeExcerpt(`${KEY}\n\u0000${'x'.repeat(500)}`);

    expect(result.length).toBeLessThanOrEqual(60);
    expect(result).not.toContain(KEY);
    expect(result.includes('\n')).toBe(false);
    expect(result.includes('\u0000')).toBe(false);
  });

  it.each([[undefined], [null], [{ a: 1 }], [Symbol('s')], [10n]])(
    'aceita qualquer tipo sem lançar (%s)',
    (value) => {
      expect(() => safeExcerpt(value)).not.toThrow();
    },
  );
});
