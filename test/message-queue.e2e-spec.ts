import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type {
  ClaimedMessage,
  MessageQueue,
} from '../src/application/ports/message-queue.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import {
  createTestApp,
  expireLock,
  resetDatabase,
  skipBackoff,
} from './helpers/test-app.js';

const TOPIC = 'test.topic';

describe('Fila em tabela (reentrega, ack/nack, DLQ)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: MessageQueue;

  beforeAll(async () => {
    ({ app, prisma, queue } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const statusOf = async (id: string) =>
    await prisma.queueMessage.findUniqueOrThrow({ where: { id } });

  it('entrega a mensagem publicada e a trava para os demais consumidores', async () => {
    await queue.publish({ topic: TOPIC, payload: { hello: 'world' } });

    const first = await queue.claim(TOPIC, 10);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      topic: TOPIC,
      payload: { hello: 'world' },
      attempts: 1,
    });
    expect((await statusOf(first[0].id)).status).toBe('PROCESSING');

    expect(await queue.claim(TOPIC, 10)).toHaveLength(0);
  });

  it('ack conclui a mensagem e ela não volta', async () => {
    await queue.publish({ topic: TOPIC, payload: {} });
    const [message] = await queue.claim(TOPIC, 1);

    await queue.ack(message.id);

    const row = await statusOf(message.id);
    expect(row.status).toBe('DONE');
    expect(row.completedAt).not.toBeNull();
    await expireLock(prisma, message.id);
    expect(await queue.claim(TOPIC, 10)).toHaveLength(0);
  });

  describe('reentrega', () => {
    it('consumidor que morre sem ack: após o prazo, a mensagem é entregue de novo', async () => {
      await queue.publish({ topic: TOPIC, payload: { n: 1 } });
      const [first] = await queue.claim(TOPIC, 1);
      expect(first.attempts).toBe(1);

      // Ainda dentro do prazo: ninguém mais a recebe.
      expect(await queue.claim(TOPIC, 1)).toHaveLength(0);

      await expireLock(prisma, first.id);
      const [second] = await queue.claim(TOPIC, 1);

      expect(second.id).toBe(first.id);
      expect(second.attempts).toBe(2);
      expect(second.payload).toEqual({ n: 1 });
    });

    it('nack devolve a mensagem com espera (backoff) e ela volta a ser entregue', async () => {
      await queue.publish({ topic: TOPIC, payload: {} });
      const [first] = await queue.claim(TOPIC, 1);

      await queue.nack(first.id, 'falhou ao processar');

      const afterNack = await statusOf(first.id);
      expect(afterNack.status).toBe('PENDING');
      expect(afterNack.lastError).toBe('falhou ao processar');
      expect(afterNack.availableAt.getTime()).toBeGreaterThan(Date.now());
      // Dentro da espera, não é entregue.
      expect(await queue.claim(TOPIC, 1)).toHaveLength(0);

      await skipBackoff(prisma);
      const [second] = await queue.claim(TOPIC, 1);
      expect(second.id).toBe(first.id);
      expect(second.attempts).toBe(2);
    });

    it('depois do limite de entregas a mensagem vai para a fila morta (DEAD) via nack', async () => {
      await queue.publish({ topic: TOPIC, payload: {} });

      for (let attempt = 1; attempt <= 5; attempt++) {
        await skipBackoff(prisma);
        const [message] = await queue.claim(TOPIC, 1);
        expect(message.attempts).toBe(attempt);
        await queue.nack(message.id, `erro ${attempt}`);
      }

      const [row] = await prisma.queueMessage.findMany();
      expect(row.status).toBe('DEAD');
      expect(row.attempts).toBe(5);
      expect(row.lastError).toBe('erro 5');
      await skipBackoff(prisma);
      expect(await queue.claim(TOPIC, 1)).toHaveLength(0);
    });

    it('consumidor que morre na última entrega também leva a mensagem para DEAD', async () => {
      await queue.publish({ topic: TOPIC, payload: {} });
      let id = '';
      for (let attempt = 1; attempt <= 5; attempt++) {
        const [message] = await queue.claim(TOPIC, 1);
        expect(message.attempts).toBe(attempt);
        id = message.id;
        await expireLock(prisma, id);
      }

      expect(await queue.claim(TOPIC, 1)).toHaveLength(0);
      expect((await statusOf(id)).status).toBe('DEAD');
    });
  });

  describe('publicação', () => {
    it('o mesmo id publicado duas vezes vira uma só mensagem', async () => {
      const id = randomUUID();
      await queue.publish({ id, topic: TOPIC, payload: { v: 1 } });
      await queue.publish({ id, topic: TOPIC, payload: { v: 2 } });

      const rows = await prisma.queueMessage.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0].payload).toEqual({ v: 1 });
    });

    it('cada tópico só entrega as suas mensagens', async () => {
      await queue.publish({ topic: 'a', payload: { t: 'a' } });
      await queue.publish({ topic: 'b', payload: { t: 'b' } });

      const fromA = await queue.claim('a', 10);
      expect(fromA.map((m) => m.payload)).toEqual([{ t: 'a' }]);
    });

    it('entrega em ordem de publicação', async () => {
      for (let n = 1; n <= 3; n++) {
        await queue.publish({ topic: TOPIC, payload: { n } });
      }
      const claimed = await queue.claim(TOPIC, 10);
      expect(claimed.map((m) => m.payload)).toEqual([
        { n: 1 },
        { n: 2 },
        { n: 3 },
      ]);
    });
  });

  it('pula a mensagem travada por outra transação em vez de esperar por ela (SKIP LOCKED)', async () => {
    await queue.publish({ topic: TOPIC, payload: { n: 1 } });
    await queue.publish({ topic: TOPIC, payload: { n: 2 } });

    await prisma.$transaction(async (tx) => {
      // Outro consumidor está com a primeira mensagem em mãos.
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM queue_messages WHERE topic = ${TOPIC}
        ORDER BY created_at LIMIT 1 FOR UPDATE`;

      const outcome = await Promise.race([
        queue.claim(TOPIC, 10),
        new Promise<'bloqueou'>((resolve) =>
          setTimeout(() => resolve('bloqueou'), 3000),
        ),
      ]);

      expect(outcome).not.toBe('bloqueou');
      const claimed = outcome as ClaimedMessage[];
      expect(claimed.map((m) => m.payload)).toEqual([{ n: 2 }]);
      expect(claimed.some((m) => m.id === locked.id)).toBe(false);
    });
  });

  it('consumidores simultâneos recebem mensagens disjuntas', async () => {
    for (let n = 0; n < 30; n++) {
      await queue.publish({ topic: TOPIC, payload: { n } });
    }

    const batches = await Promise.all([
      queue.claim(TOPIC, 10),
      queue.claim(TOPIC, 10),
      queue.claim(TOPIC, 10),
    ]);

    const ids = batches.flat().map((m) => m.id);
    expect(ids).toHaveLength(30);
    expect(new Set(ids).size).toBe(30);
  });
});
