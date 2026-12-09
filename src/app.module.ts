import { Module } from '@nestjs/common';
import { ConfigModule } from './config/app-config.js';
import { EnrichmentModule } from './enrichment/enrichment.module.js';
import { HealthController } from './health/health.controller.js';
import { InvoicesModule } from './invoices/invoices.module.js';
import { MessagingModule } from './messaging/messaging.module.js';
import { OutboxModule } from './outbox/outbox.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    MessagingModule,
    InvoicesModule,
    OutboxModule,
    EnrichmentModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
