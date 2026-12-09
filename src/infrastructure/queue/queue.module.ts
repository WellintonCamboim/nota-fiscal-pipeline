import { Global, Module } from '@nestjs/common';
import { MessageQueue } from '../../application/ports/message-queue.js';
import { PostgresMessageQueue } from './postgres-message-queue.js';

@Global()
@Module({
  providers: [{ provide: MessageQueue, useClass: PostgresMessageQueue }],
  exports: [MessageQueue],
})
export class QueueModule {}
