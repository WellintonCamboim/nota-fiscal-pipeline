export interface NewOutboxEntry {
  /** Também é o id da mensagem na fila: republicar não duplica. */
  id: string;
  invoiceId: string;
  topic: string;
  payload: unknown;
}

export interface OutboxEntry {
  id: string;
  topic: string;
  payload: unknown;
  attempts: number;
}

export abstract class OutboxRepository {
  abstract add(entry: NewOutboxEntry): Promise<void>;

  /**
   * Pega as mensagens pendentes já vencidas, travando-as até o fim da transação
   * (FOR UPDATE SKIP LOCKED): dois relays nunca pegam as mesmas.
   */
  abstract claimDue(limit: number): Promise<OutboxEntry[]>;

  abstract markPublished(id: string): Promise<void>;

  /** Registra a falha e agenda a próxima tentativa. A mensagem continua pendente. */
  abstract markFailed(
    id: string,
    failure: { attempts: number; error: string; retryInMs: number },
  ): Promise<void>;
}
