/** Texto curto e seguro de um erro desconhecido, para log e para last_error. */
export function describeError(error: unknown): string {
  const text =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'string'
        ? error
        : JSON.stringify(error);
  return text.slice(0, 500);
}
