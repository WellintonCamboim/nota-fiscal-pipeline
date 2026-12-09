import { Module } from '@nestjs/common';
import { ApplyEnrichmentResult } from './use-cases/apply-enrichment-result.js';
import { CreateInvoice } from './use-cases/create-invoice.js';
import { GetInvoice } from './use-cases/get-invoice.js';
import { PublishOutbox } from './use-cases/publish-outbox.js';

const useCases = [
  CreateInvoice,
  GetInvoice,
  ApplyEnrichmentResult,
  PublishOutbox,
];

@Module({ providers: useCases, exports: useCases })
export class ApplicationModule {}
