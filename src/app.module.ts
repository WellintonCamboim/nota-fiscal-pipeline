import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller.js';
import { InvoicesModule } from './invoices/invoices.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [PrismaModule, InvoicesModule],
  controllers: [HealthController],
})
export class AppModule {}
