import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller.js';
import { PersistenceModule } from './persistence/persistence.module.js';
import { QueueModule } from './queue/queue.module.js';

/** Adapters das portas da aplicação (banco, fila) e o endpoint operacional de saúde. */
@Module({
  imports: [PersistenceModule, QueueModule],
  controllers: [HealthController],
})
export class InfrastructureModule {}
