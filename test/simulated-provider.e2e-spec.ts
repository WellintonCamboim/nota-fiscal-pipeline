import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { MessageQueue } from '../src/application/ports/message-queue.js';
import { Topics } from '../src/application/messages/topics.js';
import type { OutboxRelay } from '../src/interfaces/workers/outbox-relay.js';
import type { ResultConsumer } from '../src/interfaces/workers/result-consumer.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import type { SimulatedProvider } from '../src/simulated-provider/simulated-provider.js';
import { realisticAccessKey } from './helpers/access-key.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';

/**
 * Fluxo completo, sem nenhuma chamada HTTP ao provedor:
 *   POST /invoices → outbox → relay → fila → provedor simulado → fila → consumidor → nota decidida
 */
describe('Pipeline completo com o provedor simulado', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: MessageQueue;
  let relay: OutboxRelay;
  let provider: SimulatedProvider;
  let consumer: ResultConsumer;

  beforeAll(async () => {
    ({ app, prisma, queue, relay, provider, consumer } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const createInvoice = async (accessKey: string) => {
    const res = await request(app.getHttpServer())
      .post('/invoices')
      .send({ accessKey })
      .expect(201);
    return res.body as { id: string };
  };

  const getInvoice = async (id: string) =>
    (await request(app.getHttpServer()).get(`/invoices/${id}`).expect(200))
      .body;

  /** Uma volta completa do pipeline, na ordem em que os workers rodariam. */
  const runPipeline = async () => {
    await relay.processBatch();
    const providerSummary = await provider.processBatch();
    const consumerSummary = await consumer.processBatch();
    return { providerSummary, consumerSummary };
  };

  it('aprovada: a nota sai de ANALISE para APROVADA com os dados vindos da chave', async () => {
    const key = realisticAccessKey(1, 4321);
    const invoice = await createInvoice(key);
    expect((await getInvoice(invoice.id)).status).toBe('ANALISE');

    const { providerSummary, consumerSummary } = await runPipeline();

    expect(providerSummary).toMatchObject({ replied: 1, retried: 0 });
    expect(consumerSummary).toMatchObject({ approved: 1, retried: 0 });
    expect(await getInvoice(invoice.id)).toMatchObject({
      status: 'APROVADA',
      cnpj: '12345678000195',
      amount: '44.21',
      issueDate: '2024-11-15T15:00:00.000Z',
      cancelled: false,
      rejectionReason: null,
    });
    expect((await getInvoice(invoice.id)).approvedAt).not.toBeNull();
  });

  it('cancelada: REJEITADA com o motivo', async () => {
    const invoice = await createInvoice(realisticAccessKey(7, 1));

    await runPipeline();

    expect(await getInvoice(invoice.id)).toMatchObject({
      status: 'REJEITADA',
      rejectionReason: 'Nota cancelada',
      approvedAt: null,
    });
  });

  it('incompleta (sem CNPJ): REJEITADA apontando o campo', async () => {
    const invoice = await createInvoice(realisticAccessKey(8, 2));

    await runPipeline();

    expect(await getInvoice(invoice.id)).toMatchObject({
      status: 'REJEITADA',
      rejectionReason: "Payload incompleto: campo 'cnpj' ausente",
    });
  });

  it('provedor silencioso: a nota continua em ANALISE e nada mais acontece', async () => {
    const invoice = await createInvoice(realisticAccessKey(9, 3));

    const { providerSummary, consumerSummary } = await runPipeline();

    expect(providerSummary).toMatchObject({ silent: 1, replied: 0 });
    expect(consumerSummary).toEqual({ retried: 0 });
    expect((await getInvoice(invoice.id)).status).toBe('ANALISE');
    // A requisição foi confirmada; não há resposta na fila.
    const reply = await prisma.queueMessage.count({
      where: { topic: Topics.ENRICHMENT_COMPLETED },
    });
    expect(reply).toBe(0);
  });

  it('resposta entregue duas vezes (T5 ponta a ponta): a nota muda uma vez só', async () => {
    const invoice = await createInvoice(realisticAccessKey(6, 4));

    const { consumerSummary } = await runPipeline();

    // Duas cópias da mesma mensagem na fila: uma aprova, a outra é duplicata.
    expect(consumerSummary).toMatchObject({ approved: 1, duplicate: 1 });
    const replies = await prisma.queueMessage.findMany({
      where: { topic: Topics.ENRICHMENT_COMPLETED },
    });
    expect(replies).toHaveLength(2);
    const ids = replies.map(
      (r) => (r.payload as { messageId: string }).messageId,
    );
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.processedMessage.count()).toBe(1);
    expect((await getInvoice(invoice.id)).status).toBe('APROVADA');
  });

  it('várias notas de cenários diferentes no mesmo lote', async () => {
    const approved = await createInvoice(realisticAccessKey(1, 10));
    const cancelled = await createInvoice(realisticAccessKey(7, 11));
    const incomplete = await createInvoice(realisticAccessKey(8, 12));
    const silent = await createInvoice(realisticAccessKey(9, 13));

    await runPipeline();

    const statuses = await Promise.all(
      [approved, cancelled, incomplete, silent].map(
        async (i) => (await getInvoice(i.id)).status,
      ),
    );
    expect(statuses).toEqual(['APROVADA', 'REJEITADA', 'REJEITADA', 'ANALISE']);
  });

  describe('o provedor é um processo à parte: reentrega e falhas', () => {
    it('requisição reentregue (o ack se perdeu): a resposta não se duplica', async () => {
      const invoice = await createInvoice(realisticAccessKey(1, 20));
      await relay.processBatch();
      await provider.processBatch(); // responde e dá ack

      // O ack "se perdeu": a fila entrega a mesma requisição de novo.
      await prisma.$executeRaw`
        UPDATE queue_messages SET status = 'PENDING', completed_at = NULL
        WHERE topic = ${Topics.ENRICHMENT_REQUESTED}`;
      expect(await provider.processBatch()).toMatchObject({ replied: 1 });

      const replies = await prisma.queueMessage.findMany({
        where: { topic: Topics.ENRICHMENT_COMPLETED },
      });
      expect(replies).toHaveLength(1); // o id da resposta deriva do da requisição
      await consumer.processBatch();
      expect((await getInvoice(invoice.id)).status).toBe('APROVADA');
    });

    it('requisição malformada vai para a fila morta e não gera resposta', async () => {
      await queue.publish({
        topic: Topics.ENRICHMENT_REQUESTED,
        payload: { messageId: 'abc', type: 'invoice.enrichment.requested' },
      });

      const summary = await provider.processBatch();

      expect(summary).toMatchObject({ malformed: 1, replied: 0 });
      const [row] = await prisma.queueMessage.findMany();
      expect(row.status).toBe('DEAD');
      expect(row.lastError).toEqual(expect.any(String));
    });

    it('falha ao publicar a resposta devolve a requisição à fila (nack) e depois responde', async () => {
      const invoice = await createInvoice(realisticAccessKey(1, 21));
      await relay.processBatch();
      const original = queue.publish.bind(queue);
      vi.spyOn(queue, 'publish').mockRejectedValueOnce(
        new Error('broker fora do ar'),
      );

      expect(await provider.processBatch()).toMatchObject({
        retried: 1,
        replied: 0,
      });
      const [request] = await prisma.queueMessage.findMany({
        where: { topic: Topics.ENRICHMENT_REQUESTED },
      });
      expect(request).toMatchObject({ status: 'PENDING', attempts: 1 });
      expect(request.lastError).toContain('broker fora do ar');

      vi.restoreAllMocks();
      vi.spyOn(queue, 'publish').mockImplementation(original);
      await prisma.$executeRaw`UPDATE queue_messages SET available_at = now() - interval '1 second' WHERE status = 'PENDING'`;
      expect(await provider.processBatch()).toMatchObject({
        replied: 1,
        retried: 0,
      });
      await consumer.processBatch();
      expect((await getInvoice(invoice.id)).status).toBe('APROVADA');
      vi.restoreAllMocks();
    });
  });
});
