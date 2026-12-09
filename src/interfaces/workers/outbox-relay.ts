import { Injectable } from '@nestjs/common';
import {
  PublishOutbox,
  type PublishResult,
} from '../../application/use-cases/publish-outbox.js';
import { AppConfig } from '../../config/app-config.js';
import { PeriodicWorker } from './periodic-worker.js';

/** Driver do outbox: dispara PublishOutbox em intervalo. Nos testes, chama-se processBatch(). */
@Injectable()
export class OutboxRelay extends PeriodicWorker {
  protected readonly workerName = 'outbox-relay';

  constructor(
    private readonly publishOutbox: PublishOutbox,
    config: AppConfig,
  ) {
    super(config);
  }

  protected run(): Promise<PublishResult> {
    return this.processBatch();
  }

  processBatch(limit = 50): Promise<PublishResult> {
    return this.publishOutbox.execute(limit);
  }
}
