import type { Invoice } from '../../domain/invoice.js';

/** Persistência das notas. As semânticas do banco que importam têm nome próprio. */
export abstract class InvoiceRepository {
  abstract findById(id: string): Promise<Invoice | null>;
  abstract findByAccessKey(accessKey: string): Promise<Invoice | null>;

  /**
   * Cria a nota em ANALISE, no banco, num único passo (INSERT ... ON CONFLICT DO
   * NOTHING). Devolve null se a chave já existia: é o que garante uma nota por
   * chave mesmo com requisições simultâneas (R5).
   */
  abstract insertIfAbsent(accessKey: string): Promise<Invoice | null>;

  /** Trava a nota (SELECT ... FOR UPDATE) até o fim da transação. */
  abstract lockByAccessKey(accessKey: string): Promise<Invoice | null>;

  /**
   * Grava a decisão. Só altera nota ainda em ANALISE e lança se nada foi
   * alterado: uma decisão nunca sobrescreve outra.
   */
  abstract saveDecision(invoice: Invoice): Promise<void>;
}
