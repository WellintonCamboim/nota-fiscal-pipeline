import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { ProcessResultService } from '../../src/enrichment/process-result.service.js';
import { ResultConsumer } from '../../src/enrichment/result-consumer.js';
import { MessageQueue } from '../../src/messaging/message-queue.js';
import { OutboxRelay } from '../../src/outbox/outbox-relay.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { createIsolatedDatabase } from './test-database.js';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  queue: MessageQueue;
  relay: OutboxRelay;
  consumer: ResultConsumer;
  processResult: ProcessResultService;
}

/**
 * Cria a aplicação sobre um banco exclusivo deste arquivo de teste. O banco é
 * descartado quando app.close() é chamado.
 */
export async function createTestApp(): Promise<TestApp> {
  const database = await createIsolatedDatabase();
  process.env.DATABASE_URL = database.url;
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  const closeApp = app.close.bind(app);
  app.close = async () => {
    await closeApp();
    await database.drop();
  };
  return {
    app,
    prisma: app.get(PrismaService),
    queue: app.get(MessageQueue),
    relay: app.get(OutboxRelay),
    consumer: app.get(ResultConsumer),
    processResult: app.get(ProcessResultService),
  };
}

/** Esvazia as tabelas entre os testes (a suíte compartilha um único banco). */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE processed_messages, outbox, queue_messages, invoices CASCADE',
  );
}

/**
 * Simula a passagem do tempo sem dormir: o consumidor "morreu" e o prazo de
 * visibilidade da mensagem expirou.
 */
export async function expireLock(
  prisma: PrismaService,
  messageId: string,
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE queue_messages SET locked_until = now() - interval '1 second'
    WHERE id = ${messageId}::uuid`;
}

/** Simula a passagem da espera de retentativa (backoff). */
export async function skipBackoff(prisma: PrismaService): Promise<void> {
  await prisma.$executeRaw`
    UPDATE queue_messages SET available_at = now() - interval '1 second'
    WHERE status = 'PENDING'`;
  await prisma.$executeRaw`
    UPDATE outbox SET next_attempt_at = now() - interval '1 second'
    WHERE status = 'PENDING'`;
}
