import { evaluateResult, type ProviderResult } from './evaluate-result.js';
import { InvoiceStatus } from './invoice-status.js';

export interface InvoiceProps {
  id: string;
  accessKey: string;
  status: InvoiceStatus;
  cnpj: string | null;
  /** Decimal em texto (ex.: "1500.00"): dinheiro nunca passa por ponto flutuante (D10). */
  amount: string | null;
  issueDate: Date | null;
  cancelled: boolean | null;
  rejectionReason: string | null;
  approvedAt: Date | null;
  rejectedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Resultado de aplicar um resultado do provedor a uma nota em análise. */
export interface Transition {
  kind: 'approved' | 'rejected';
  /** A nota já no novo estado. A original não é alterada. */
  invoice: Invoice;
}

/**
 * A nota fiscal. Dona da máquina de estados: só ANALISE pode virar APROVADA ou
 * REJEITADA, e esses dois são finais (D3). Não conhece banco nem mensagens.
 */
export class Invoice implements InvoiceProps {
  readonly id!: string;
  readonly accessKey!: string;
  readonly status!: InvoiceStatus;
  readonly cnpj!: string | null;
  readonly amount!: string | null;
  readonly issueDate!: Date | null;
  readonly cancelled!: boolean | null;
  readonly rejectionReason!: string | null;
  readonly approvedAt!: Date | null;
  readonly rejectedAt!: Date | null;
  readonly createdAt!: Date;
  readonly updatedAt!: Date;

  constructor(props: InvoiceProps) {
    Object.assign(this, props);
  }

  /** Cópia plana das propriedades, base para derivar o novo estado. */
  private toProps(): InvoiceProps {
    return {
      id: this.id,
      accessKey: this.accessKey,
      status: this.status,
      cnpj: this.cnpj,
      amount: this.amount,
      issueDate: this.issueDate,
      cancelled: this.cancelled,
      rejectionReason: this.rejectionReason,
      approvedAt: this.approvedAt,
      rejectedAt: this.rejectedAt,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  isDecided(): boolean {
    return this.status !== InvoiceStatus.ANALISE;
  }

  /**
   * Aplica o resultado do provedor (R2 e R3). Devolve null se a nota já foi
   * decidida: o primeiro resultado vale e os seguintes são ignorados (D3).
   */
  apply(result: ProviderResult, now: Date): Transition | null {
    if (this.isDecided()) return null;

    const decision = evaluateResult(result);
    if (decision.status === InvoiceStatus.APROVADA) {
      return {
        kind: 'approved',
        invoice: new Invoice({
          ...this.toProps(),
          status: InvoiceStatus.APROVADA,
          cnpj: decision.data.cnpj,
          amount: decision.data.amount,
          issueDate: decision.data.issueDate,
          cancelled: false,
          approvedAt: now,
        }),
      };
    }
    return {
      kind: 'rejected',
      invoice: new Invoice({
        ...this.toProps(),
        status: InvoiceStatus.REJEITADA,
        rejectionReason: decision.rejectionReason,
        rejectedAt: now,
      }),
    };
  }
}
