import { Logger } from '@nestjs/common';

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
      this.current = this.run()
        .then(() => undefined)
        .catch((error: unknown) => {
          this.logger.error({
            event: `${this.name}.failed`,
            error: String(error),
          });
        })
        .finally(() => {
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
