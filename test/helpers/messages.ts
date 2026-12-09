import { randomUUID } from 'node:crypto';
import type { EnrichmentCompleted } from '../../src/application/messages/contracts.js';
import { Topics } from '../../src/application/messages/topics.js';

type Data = EnrichmentCompleted['data'];

/** Mensagem de volta como o provedor a publicaria (resultado completo por padrão). */
export function completedMessage(
  accessKey: string,
  data: Partial<Data> = {},
  messageId: string = randomUUID(),
): EnrichmentCompleted {
  return {
    messageId,
    type: Topics.ENRICHMENT_COMPLETED,
    version: 1,
    occurredAt: new Date().toISOString(),
    data: {
      accessKey,
      cnpj: '12345678000195',
      amount: '1500.00',
      issueDate: '2024-11-20T14:30:00-03:00',
      cancelled: false,
      ...data,
    },
  };
}

/** Variante que omite um campo (em vez de mandá-lo como undefined/null). */
export function completedMessageWithout(
  accessKey: string,
  field: keyof Omit<Data, 'accessKey'>,
): EnrichmentCompleted {
  const message = completedMessage(accessKey);
  delete message.data[field];
  return message;
}
