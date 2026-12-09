import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { MessageQueue } from '../../src/messaging/message-queue.js';
import { OutboxRelay } from '../../src/outbox/outbox-relay.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  queue: MessageQueue;
  relay: OutboxRelay;
}

export async function createTestApp(): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return {
    app,
    prisma: app.get(PrismaService),
    queue: app.get(MessageQueue),
    relay: app.get(OutboxRelay),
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
