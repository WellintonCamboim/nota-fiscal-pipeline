/** Mensagem entregue a um consumidor por claim(). */
export interface ClaimedMessage<TPayload = unknown> {
  id: string;
  topic: string;
  payload: TPayload;
  /** Quantas vezes já foi entregue, contando esta. > 1 indica reentrega. */
  attempts: number;
}

export interface PublishInput {
  /** Se informado, a publicação é idempotente: o mesmo id não duplica a mensagem. */
  id?: string;
  topic: string;
  payload: unknown;
}

/**
 * Porta do broker. A implementação deste desafio é uma tabela PostgreSQL;
 * trocar por RabbitMQ ou SQS é escrever outro adapter, sem tocar no domínio.
 * Semântica: at-least-once. Quem não confirma (ack) recebe a mensagem de novo.
 */
export abstract class MessageQueue {
  abstract publish(input: PublishInput): Promise<void>;
  abstract claim(topic: string, limit: number): Promise<ClaimedMessage[]>;
  abstract ack(id: string): Promise<void>;
  abstract nack(id: string, error: string): Promise<void>;
  /** Manda direto para a fila morta, sem novas tentativas (mensagem que nunca será válida). */
  abstract deadLetter(id: string, error: string): Promise<void>;
}
