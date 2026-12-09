import { Module } from '@nestjs/common';
import { ProcessResultService } from './process-result.service.js';
import { ResultConsumer } from './result-consumer.js';

@Module({
  providers: [ProcessResultService, ResultConsumer],
  exports: [ProcessResultService, ResultConsumer],
})
export class EnrichmentModule {}
