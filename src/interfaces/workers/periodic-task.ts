import { Logger } from '@nestjs/common';
import { describeError } from '../../application/describe-error.js';

/**
 * Executa uma tarefa em intervalo fixo, sem sobreposição: se a rodada anterior
 * ainda não terminou, a próxima é pulada. Erros são logados e não derrubam o
 * processo. stop() espera a rodada em andamento terminar.
 */
export class PeriodicTask {
  private readonly logger: Logger;
  private timer?: NodeJS.Timeout;
  private current?: Promise<void>;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly run: () => Promise<unknown>,
  ) {
    this.logger = new Logger(name);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.current) return;
      // async: uma exceção síncrona de run() vira rejeição e cai no catch abaixo,
      // em vez de escapar do setInterval e derrubar o processo.
      // A limpeza fica num .then(): ele só roda DEPOIS da atribuição. Num finally
      // dentro da função async, uma falha síncrona limparia `current` antes de ele
      // ser atribuído e as rodadas seguintes seriam puladas para sempre.
      this.current = (async () => {
        try {
          await this.run();
        } catch (error) {
          this.logger.error({
            event: `${this.name}.failed`,
            error: describeError(error),
          });
        }
      })().then(() => {
        this.current = undefined;
      });
    }, this.intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.current;
  }
}
