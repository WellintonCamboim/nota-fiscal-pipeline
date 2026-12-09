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

/**
 * Chave com o layout real da NF-e (UF, AAMM, CNPJ, modelo, série, número,
 * emissão, código), em que o último dígito do código escolhe o cenário do
 * provedor simulado (ver src/simulated-provider/scenarios.ts).
 */
export function realisticAccessKey(
  scenarioDigit: number,
  invoiceNumber = 123,
  cnpj = '12345678000195',
): string {
  const base =
    '35' + // UF
    '2411' + // AAMM
    cnpj +
    '55' + // modelo
    '001' + // série
    String(invoiceNumber).padStart(9, '0') +
    '1' + // tipo de emissão
    `0000000${scenarioDigit}`; // código numérico; o último dígito é o cenário
  return accessKeyFromBase(base);
}
