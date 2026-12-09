import { Global, Module } from '@nestjs/common';
import { InvoiceRepository } from '../../application/ports/invoice.repository.js';
import { UnitOfWork } from '../../application/ports/unit-of-work.js';
import { PrismaInvoiceRepository } from './prisma-invoice.repository.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';
import { PrismaService } from './prisma.service.js';

@Global()
@Module({
  providers: [
    PrismaService,
    { provide: UnitOfWork, useClass: PrismaUnitOfWork },
    // Leituras fora de transação usam o cliente comum.
    {
      provide: InvoiceRepository,
      useFactory: (prisma: PrismaService) =>
        new PrismaInvoiceRepository(prisma),
      inject: [PrismaService],
    },
  ],
  exports: [PrismaService, UnitOfWork, InvoiceRepository],
})
export class PersistenceModule {}
