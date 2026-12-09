/**
 * Texto curto e seguro de um erro desconhecido, para log e para `last_error`.
 * É chamado dentro de blocos `catch`, então **nunca pode lançar**: quem trata um erro
 * não pode criar outro (valores sem representação em JSON, objetos circulares e BigInt
 * já derrubaram implementações ingênuas).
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
  return text.slice(0, 500);
}
