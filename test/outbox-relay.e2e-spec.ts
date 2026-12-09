import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Topics } from '../src/application/messages/topics.js';
import type { MessageQueue } from '../src/application/ports/message-queue.js';
import type { OutboxRelay } from '../src/interfaces/workers/outbox-relay.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import { generateAccessKey } from './helpers/access-key.js';
import {
  createTestApp,
  resetDatabase,
  skipBackoff,
} from './helpers/test-app.js';

describe('Outbox relay (T1 e R7)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: MessageQueue;
  let relay: OutboxRelay;

  beforeAll(async () => {
    ({ app, prisma, queue, relay } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    vi.restoreAllMocks();
  });

  const createInvoice = async (sequence: number) => {
    const res = await request(app.getHttpServer())
      .post('/invoices')
      .send({ accessKey: generateAccessKey(sequence) })
      .expect(201);
    return res.body as { id: string; accessKey: string };
  };

  it('T1: publica a mensagem de ida (id da nota + chave) na fila e marca o outbox como PUBLISHED', async () => {
    const invoice = await createInvoice(1);

    const result = await relay.processBatch();

    expect(result).toEqual({ published: 1, failed: 0 });
    const outbox = await prisma.outbox.findFirstOrThrow();
    expect(outbox).toMatchObject({ status: 'PUBLISHED', attempts: 1 });
    expect(outbox.publishedAt).not.toBeNull();

    const [message] = await queue.claim(Topics.ENRICHMENT_REQUESTED, 10);
    expect(message.id).toBe(outbox.id);
    expect(message.payload).toMatchObject({
      messageId: outbox.id,
      type: 'invoice.enrichment.requested',
      data: { invoiceId: invoice.id, accessKey: invoice.accessKey },
    });
  });

  it('não republica o que já foi publicado', async () => {
    await createInvoice(2);
    await relay.processBatch();

    expect(await relay.processBatch()).toEqual({ published: 0, failed: 0 });
    expect(await prisma.queueMessage.count()).toBe(1);
  });

  it('o relay não altera a nota', async () => {
    const invoice = await createInvoice(3);
    await relay.processBatch();

    const row = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });
    expect(row.status).toBe('ANALISE');
    expect(row.approvedAt).toBeNull();
  });

  describe('R7: falha ao publicar não perde a nota nem a aprova', () => {
    it('o request responde 201 e a mensagem é entregue depois que o broker volta', async () => {
      vi.spyOn(queue, 'publish').mockRejectedValue(
        new Error('broker fora do ar'),
      );

      // O request não publica nada, então o broker fora do ar não o afeta.
      const invoice = await createInvoice(10);
      const failed = await relay.processBatch();

      expect(failed).toEqual({ published: 0, failed: 1 });
      const row = await prisma.invoice.findUniqueOrThrow({
        where: { id: invoice.id },
      });
      expect(row.status).toBe('ANALISE');
      expect(row.approvedAt).toBeNull();

      const outbox = await prisma.outbox.findFirstOrThrow();
      expect(outbox).toMatchObject({ status: 'PENDING', attempts: 1 });
      expect(outbox.lastError).toContain('broker fora do ar');
      expect(outbox.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
      expect(await prisma.queueMessage.count()).toBe(0);

      // Broker de volta. Dentro da espera, nada é tentado.
      vi.restoreAllMocks();
      expect(await relay.processBatch()).toEqual({ published: 0, failed: 0 });

      await skipBackoff(prisma);
      expect(await relay.processBatch()).toEqual({ published: 1, failed: 0 });
      const published = await prisma.outbox.findFirstOrThrow();
      expect(published).toMatchObject({ status: 'PUBLISHED', attempts: 2 });
      expect(published.lastError).toBeNull();
      expect(await prisma.queueMessage.count()).toBe(1);
    });

    it('a espera entre tentativas cresce (backoff exponencial)', async () => {
      vi.spyOn(queue, 'publish').mockRejectedValue(new Error('fora'));
      await createInvoice(11);

      const waits: number[] = [];
      for (let n = 0; n < 3; n++) {
        await skipBackoff(prisma);
        await relay.processBatch();
        const row = await prisma.outbox.findFirstOrThrow();
        waits.push(row.nextAttemptAt.getTime() - Date.now());
      }

      expect(waits[1]).toBeGreaterThan(waits[0]);
      expect(waits[2]).toBeGreaterThan(waits[1]);
    });

    it('uma mensagem com falha não trava as demais do lote', async () => {
      const first = await createInvoice(12);
      await createInvoice(13);
      const original = queue.publish.bind(queue);
      vi.spyOn(queue, 'publish').mockImplementation(async (input) => {
        const payload = input.payload as { data: { invoiceId: string } };
        if (payload.data.invoiceId === first.id)
          throw new Error('só esta falha');
        return original(input);
      });

      expect(await relay.processBatch()).toEqual({ published: 1, failed: 1 });
      expect(await prisma.queueMessage.count()).toBe(1);
      expect(await prisma.outbox.count({ where: { status: 'PENDING' } })).toBe(
        1,
      );
    });
  });

  describe('republicação e concorrência', () => {
    it('publicar de novo a mesma mensagem do outbox não duplica na fila', async () => {
      await createInvoice(20);
      await relay.processBatch();
      // Falha parcial: publicou, mas a marcação no outbox não foi confirmada.
      await prisma.$executeRaw`UPDATE outbox SET status = 'PENDING', published_at = NULL`;

      expect(await relay.processBatch()).toEqual({ published: 1, failed: 0 });
      expect(await prisma.queueMessage.count()).toBe(1);
    });

    it('pula a mensagem travada por outro relay em vez de esperar por ela (SKIP LOCKED)', async () => {
      const first = await createInvoice(25);
      const second = await createInvoice(26);

      await prisma.$transaction(async (tx) => {
        // Outro relay está com a mensagem da primeira nota em mãos.
        await tx.$queryRaw`
          SELECT id FROM outbox WHERE invoice_id = ${first.id}::uuid FOR UPDATE`;

        const outcome = await Promise.race([
          relay.processBatch(),
          new Promise<'bloqueou'>((resolve) =>
            setTimeout(() => resolve('bloqueou'), 3000),
          ),
        ]);

        expect(outcome).toEqual({ published: 1, failed: 0 });
        const queued = await prisma.queueMessage.findMany();
        expect(queued).toHaveLength(1);
        expect(queued[0].payload).toMatchObject({
          data: { invoiceId: second.id },
        });
      });
    });

    it('dois relays simultâneos publicam cada mensagem uma única vez', async () => {
      for (let n = 30; n < 40; n++) await createInvoice(n);

      const [a, b] = await Promise.all([
        relay.processBatch(),
        relay.processBatch(),
      ]);

      expect(a.published + b.published).toBe(10);
      expect(a.failed + b.failed).toBe(0);
      expect(await prisma.queueMessage.count()).toBe(10);
      expect(
        await prisma.outbox.count({ where: { status: 'PUBLISHED' } }),
      ).toBe(10);
    });
  });
});
