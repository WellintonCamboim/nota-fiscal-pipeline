import { Module } from '@nestjs/common';
import { ConfigModule } from './config/app-config.js';
import { InfrastructureModule } from './infrastructure/infrastructure.module.js';
import { HttpModule } from './interfaces/http/http.module.js';
import { WorkersModule } from './interfaces/workers/workers.module.js';
import { SimulatedProviderModule } from './simulated-provider/simulated-provider.module.js';

/**
 * Composição. Dependências apontam para dentro:
 *   interfaces -> application -> domain  <-  infrastructure (implementa as portas)
 */
@Module({
  imports: [
    ConfigModule,
    InfrastructureModule,
    HttpModule,
    WorkersModule,
    SimulatedProviderModule,
  ],
})
export class AppModule {}
