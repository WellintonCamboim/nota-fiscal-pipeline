import { Module } from '@nestjs/common';
import { ApplicationModule } from '../../application/application.module.js';
import { OutboxRelay } from './outbox-relay.js';
import { ResultConsumer } from './result-consumer.js';

@Module({
  imports: [ApplicationModule],
  providers: [OutboxRelay, ResultConsumer],
  exports: [OutboxRelay, ResultConsumer],
})
export class WorkersModule {}
