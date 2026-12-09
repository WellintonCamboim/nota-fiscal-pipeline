import { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { PeriodicTask } from './periodic-task.js';

/**
 * Base dos workers: liga o intervalo na subida da aplicação (se os workers
 * estiverem habilitados) e espera a rodada em andamento terminar no desligamento.
 * Cada worker implementa run(); nos testes ela é chamada diretamente.
 */
export abstract class PeriodicWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  protected abstract readonly workerName: string;
  private task?: PeriodicTask;

  protected constructor(protected readonly config: AppConfig) {}

  protected abstract run(): Promise<unknown>;

  /** Por padrão, todo worker segue o interruptor geral. Pode ser restringido. */
  protected isEnabled(): boolean {
    return this.config.workersEnabled;
  }

  onApplicationBootstrap(): void {
    if (!this.isEnabled()) return;
    this.task = new PeriodicTask(
      this.workerName,
      this.config.workerIntervalMs,
      () => this.run(),
    );
    this.task.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.task?.stop();
  }
}
