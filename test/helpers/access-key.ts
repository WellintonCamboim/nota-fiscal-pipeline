import { calculateCheckDigit } from '../../src/domain/access-key.js';

/** Completa 43 dígitos com o DV módulo 11, formando uma chave válida. */
export function accessKeyFromBase(base43: string): string {
  if (!/^\d{43}$/.test(base43)) {
    throw new Error('A base deve ter 43 dígitos');
  }
  return `${base43}${calculateCheckDigit(base43)}`;
}

/** Gera uma chave válida e única a partir de um número de sequência. */
export function generateAccessKey(sequence = 1): string {
  const base = `3524${String(sequence).padStart(39, '0')}`;
  return accessKeyFromBase(base);
}
