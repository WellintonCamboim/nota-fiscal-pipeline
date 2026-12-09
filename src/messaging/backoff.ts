/**
 * Espera exponencial entre tentativas: base, 2*base, 4*base... limitada a max.
 * `attempts` é o número de tentativas já feitas (>= 1).
 */
export function backoffMs(
  attempts: number,
  baseMs: number,
  maxMs: number,
): number {
  const exponent = Math.max(attempts - 1, 0);
  return Math.min(baseMs * 2 ** exponent, maxMs);
}
