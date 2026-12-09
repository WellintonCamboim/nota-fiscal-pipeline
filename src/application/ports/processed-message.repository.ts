/** Inbox: registro das mensagens de volta já aplicadas (R6). */
export abstract class ProcessedMessageRepository {
  /**
   * Registra o messageId. Devolve false se já estava registrado, ou seja, se é
   * uma reentrega (INSERT ... ON CONFLICT DO NOTHING).
   */
  abstract register(
    messageId: string,
    topic: string,
    invoiceId: string,
  ): Promise<boolean>;
}
