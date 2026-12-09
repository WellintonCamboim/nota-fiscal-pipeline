import { calcularDigitoVerificador } from '../../src/domain/chave-acesso.js';

/** Completa 43 dígitos com o DV módulo 11, formando uma chave válida. */
export function chaveComBase(base43: string): string {
  if (!/^\d{43}$/.test(base43)) {
    throw new Error('A base deve ter 43 dígitos');
  }
  return `${base43}${calcularDigitoVerificador(base43)}`;
}

/** Gera uma chave válida e única a partir de um número de sequência. */
export function gerarChave(sequencia = 1): string {
  const base = `3524${String(sequencia).padStart(39, '0')}`;
  return chaveComBase(base);
}
