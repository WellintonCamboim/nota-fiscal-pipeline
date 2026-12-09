import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CREATE_APP_OPTIONS, configureApp } from '../../src/configure-app.js';
import { ApplyEnrichmentResult } from '../../src/application/use-cases/apply-enrichment-result.js';
import { ResultConsumer } from '../../src/interfaces/workers/result-consumer.js';
import { SimulatedProvider } from '../../src/simulated-provider/simulated-provider.js';
import { MessageQueue } from '../../src/application/ports/message-queue.js';
import { OutboxRelay } from '../../src/interfaces/workers/outbox-relay.js';
import { PrismaService } from '../../src/infrastructure/persistence/prisma.service.js';
import { createIsolatedDatabase } from './test-database.js';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  queue: MessageQueue;
  relay: OutboxRelay;
  consumer: ResultConsumer;
  provider: SimulatedProvider;
  processResult: ApplyEnrichmentResult;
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
  // A mesma configuração de segurança e de erros que o main.ts aplica em produção.
  const app =
    moduleRef.createNestApplication<NestExpressApplication>(CREATE_APP_OPTIONS);
  configureApp(app);
  // Testes silenciosos: o Nest loga os erros 500 que alguns testes provocam de propósito.
  // Para depurar, rode com E2E_LOGS=1.
  if (!process.env.E2E_LOGS) app.useLogger(false);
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
    provider: app.get(SimulatedProvider),
    processResult: app.get(ApplyEnrichmentResult),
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
