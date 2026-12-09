import { Injectable, Logger } from '@nestjs/common';
import { evaluateResult } from '../domain/evaluate-result.js';
import { InvoiceStatus, isFinalStatus } from '../domain/invoice-status.js';
import { parseEnrichmentCompleted } from '../messaging/contracts.js';
import { Topics } from '../messaging/topics.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type ProcessOutcome =
  | { outcome: 'approved' | 'rejected' }
  /** Mesma mensagem entregue de novo: nada muda (R6). */
  | { outcome: 'duplicate' }
  /** A chave não existe: a volta não cria nota (R4). */
  | { outcome: 'unknown_key' }
  /** Mensagem diferente para nota já decidida: ignorada (D3). */
  | { outcome: 'already_decided' }
  /** Envelope inválido: nunca será processável (D4). */
  | { outcome: 'malformed'; reason: string };

type Decided = { outcome: 'approved' | 'rejected' };

/**
 * Aplica a mensagem de volta à nota. Tudo numa única transação (D8):
 *   1. trava a nota pela chave (SELECT ... FOR UPDATE); sem nota, encerra sem gravar (R4);
 *   2. registra o messageId na inbox; se já estava lá, é reentrega e encerra (R6);
 *   3. se a nota já está decidida, encerra (D3);
 *   4. decide (R2/R3) e grava.
 * O ack na fila só acontece depois do commit: se o processo cair entre os dois,
 * a mensagem volta e a inbox a descarta.
 */
@Injectable()
export class ProcessResultService {
  private readonly logger = new Logger(ProcessResultService.name);

  constructor(private readonly prisma: PrismaService) {}

  async process(raw: unknown): Promise<ProcessOutcome> {
    const parsed = parseEnrichmentCompleted(raw);
    if (!parsed.ok) {
      this.logger.error({
        event: 'invoice.result.malformed',
        reason: parsed.reason,
      });
      return { outcome: 'malformed', reason: parsed.reason };
    }
    const { messageId, accessKey, result } = parsed.message;

    const processed = await this.prisma.$transaction(
      async (tx): Promise<ProcessOutcome & { invoiceId?: string }> => {
        const rows = await tx.$queryRaw<
          { id: string; status: InvoiceStatus }[]
        >`
          SELECT id, status FROM invoices
          WHERE access_key = ${accessKey}
          FOR UPDATE`;
        if (rows.length === 0) return { outcome: 'unknown_key' };
        const invoice = rows[0];

        const inserted = await tx.$queryRaw<{ message_id: string }[]>`
          INSERT INTO processed_messages (message_id, topic, invoice_id)
          VALUES (${messageId}::uuid, ${Topics.ENRICHMENT_COMPLETED}, ${invoice.id}::uuid)
          ON CONFLICT (message_id) DO NOTHING
          RETURNING message_id`;
        if (inserted.length === 0) {
          return { outcome: 'duplicate', invoiceId: invoice.id };
        }

        if (isFinalStatus(invoice.status)) {
          return { outcome: 'already_decided', invoiceId: invoice.id };
        }

        const decision = evaluateResult(result);
        const decidedAt = new Date();
        const data =
          decision.status === InvoiceStatus.APROVADA
            ? {
                status: InvoiceStatus.APROVADA,
                cnpj: decision.data.cnpj,
                amount: decision.data.amount,
                issueDate: decision.data.issueDate,
                cancelled: false,
                approvedAt: decidedAt,
              }
            : {
                status: InvoiceStatus.REJEITADA,
                rejectionReason: decision.rejectionReason,
                rejectedAt: decidedAt,
              };
        // O filtro por status é um cinto a mais além do lock: nunca sobrescreve decisão.
        const { count } = await tx.invoice.updateMany({
          where: { id: invoice.id, status: InvoiceStatus.ANALISE },
          data,
        });
        if (count !== 1) {
          throw new Error(`Nota ${invoice.id} não estava mais em análise`);
        }
        const outcome: Decided = {
          outcome:
            decision.status === InvoiceStatus.APROVADA
              ? 'approved'
              : 'rejected',
        };
        return { ...outcome, invoiceId: invoice.id };
      },
    );

    this.logOutcome(processed, messageId, accessKey);
    return processed.outcome === 'malformed'
      ? processed
      : { outcome: processed.outcome };
  }

  private logOutcome(
    processed: ProcessOutcome & { invoiceId?: string },
    messageId: string,
    accessKey: string,
  ): void {
    const base = { messageId, invoiceId: processed.invoiceId };
    switch (processed.outcome) {
      case 'approved':
        this.logger.log({ event: 'invoice.approved', ...base });
        break;
      case 'rejected':
        this.logger.log({ event: 'invoice.rejected', ...base });
        break;
      case 'duplicate':
        this.logger.debug({ event: 'invoice.result.duplicate', ...base });
        break;
      case 'already_decided':
        this.logger.warn({ event: 'invoice.result.already_decided', ...base });
        break;
      case 'unknown_key':
        this.logger.warn({
          event: 'invoice.result.unknown_key',
          messageId,
          accessKey,
        });
        break;
      default:
        break;
    }
  }
}
