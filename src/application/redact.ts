/**
 * Privacidade dos logs e do `last_error`. Nada que chega ao log ou ao banco como texto
 * de erro pode carregar dados de negócio. O que se protege:
 *   - a chave de acesso (44 dígitos; os dígitos 7 a 20 SÃO o CNPJ do emitente);
 *   - o CNPJ (14 dígitos);
 *   - a linha inteira de uma restrição violada, que o PostgreSQL pode anexar ao erro
 *     (`Failing row contains (...)`, com CNPJ, valor e datas) e o valor de uma chave
 *     duplicada (`Key (access_key)=(...)`).
 */

const ACCESS_KEY = /(?<!\d)\d{44}(?!\d)/g;
const CNPJ = /(?<!\d)\d{14}(?!\d)/g;
// Do marcador até o fim da linha: a linha da tabela pode ter parênteses por dentro.
const POSTGRES_ROW = /Failing row contains \(.*$/gim;
const POSTGRES_KEY = /Key \(.*$/gim;

/** Remove de um texto qualquer o que identifica uma nota ou um emitente. */
export function redactSensitive(text: string): string {
  return text
    .replace(POSTGRES_ROW, 'Failing row contains ([omitido])')
    .replace(POSTGRES_KEY, 'Key ([omitido])')
    .replace(ACCESS_KEY, '[chave-omitida]')
    .replace(CNPJ, '[cnpj-omitido]');
}

// Caminho de arquivo de código (/app/dist/x.js:10:5, C:\proj\x.ts:3).
const SOURCE_PATH =
  /(?:[A-Za-z]:)?(?:[\\/][\w.@-]+)+\.(?:ts|js|mjs|cjs)(?::\d+){0,2}/g;
// Trecho de código que o Prisma anexa aos erros: "  42 código" e "→ 45   código".
const CODE_FRAME_LINE = /^[ \t]*→?[ \t]*\d+[ \t].*$/gm;

/**
 * Deixa um texto de erro numa linha só, sem caminhos de arquivo nem trechos do código-fonte
 * (os erros do Prisma trazem os dois). O `last_error` é gravado no banco: não deve guardar
 * detalhes internos além do necessário para diagnosticar.
 */
export function compactErrorText(text: string): string {
  return text
    .replace(CODE_FRAME_LINE, '')
    .replace(SOURCE_PATH, '[arquivo]')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
}

/**
 * Forma mascarada da chave de acesso para os logs: só os 8 últimos dígitos (código numérico
 * e DV), que NÃO incluem o CNPJ. Basta para correlacionar com o banco, sem expor a chave.
 */
export function maskAccessKey(accessKey: string): string {
  return accessKey.length >= 8 ? `…${accessKey.slice(-8)}` : '[inválida]';
}

/** Valor vindo de uma mensagem externa, seguro para entrar num motivo: curto e sem dados. */
export function safeExcerpt(value: unknown, max = 60): string {
  return redactSensitive(String(value))
    .replace(/[^\x20-\x7E]/g, '?')
    .slice(0, max);
}
