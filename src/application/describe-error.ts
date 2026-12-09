import { compactErrorText, redactSensitive } from './redact.js';

/**
 * Texto curto e seguro de um erro desconhecido, para log e para `last_error`.
 *  - **Nunca lança**: é chamado dentro de blocos `catch`, e quem trata um erro não pode criar
 *    outro (valores sem representação em JSON, objetos circulares e BigInt já derrubaram
 *    implementações ingênuas).
 *  - **Nunca carrega dados de negócio** (chave de acesso, CNPJ, linha de tabela) nem detalhes
 *    internos (caminhos de arquivo e trechos de código dos erros do Prisma).
 */
export function describeError(error: unknown): string {
  let text: string;
  if (error instanceof Error) {
    text = `${error.name}: ${error.message}`;
  } else if (typeof error === 'string') {
    text = error;
  } else {
    try {
      // JSON.stringify devolve `undefined` (não um texto) para undefined, funções e símbolos.
      text = JSON.stringify(error) ?? String(error);
    } catch {
      // Objeto circular, BigInt…: sem representação em JSON.
      text = Object.prototype.toString.call(error);
    }
  }
  return redactSensitive(compactErrorText(text)).slice(0, 500);
}
