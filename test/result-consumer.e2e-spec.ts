import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { ApplyEnrichmentResult } from '../src/application/use-cases/apply-enrichment-result.js';
import type { ResultConsumer } from '../src/interfaces/workers/result-consumer.js';
import type { MessageQueue } from '../src/application/ports/message-queue.js';
import { Topics } from '../src/application/messages/topics.js';
import type { OutboxRelay } from '../src/interfaces/workers/outbox-relay.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import { generateAccessKey } from './helpers/access-key.js';
import {
  completedMessage,
  completedMessageWithout,
} from './helpers/messages.js';
import {
  createTestApp,
  expireLock,
  resetDatabase,
  skipBackoff,
} from './helpers/test-app.js';

/** O provedor é externo: aqui ele "responde" publicando a mensagem de volta na fila. */
describe('Consumo da mensagem de volta (T2, T3, T5, R4, D3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: MessageQueue;
  let relay: OutboxRelay;
  let consumer: ResultConsumer;
  let processResult: ApplyEnrichmentResult;

  beforeAll(async () => {
    ({ app, prisma, queue, relay, consumer, processResult } =
      await createTestApp());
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

  const getInvoice = async (id: string) =>
    prisma.invoice.findUniqueOrThrow({ where: { id } });

  const providerReplies = (message: object) =>
    queue.publish({ topic: Topics.ENRICHMENT_COMPLETED, payload: message });

  describe('aprovação só depois de um resultado completo (T2, R2)', () => {
    it('a nota segue em ANALISE até o provedor responder, mesmo com a ida já publicada', async () => {
      const invoice = await createInvoice(1);

      await relay.processBatch();
      expect(await consumer.processBatch()).toEqual({ retried: 0 });

      const row = await getInvoice(invoice.id);
      expect(row.status).toBe('ANALISE');
      expect(row.approvedAt).toBeNull();
    });

    it('resultado completo e não cancelado aprova, grava os dados e a data de aprovação', async () => {
      const invoice = await createInvoice(2);
      await relay.processBatch();
      await providerReplies(completedMessage(invoice.accessKey));

      const summary = await consumer.processBatch();

      expect(summary).toEqual({ approved: 1, retried: 0 });
      const row = await getInvoice(invoice.id);
      expect(row).toMatchObject({
        status: 'APROVADA',
        cnpj: '12345678000195',
        cancelled: false,
        rejectionReason: null,
        rejectedAt: null,
      });
      expect(row.amount?.toFixed(2)).toBe('1500.00');
      expect(row.issueDate?.toISOString()).toBe('2024-11-20T17:30:00.000Z');
      expect(row.approvedAt).not.toBeNull();

      const response = await request(app.getHttpServer())
        .get(`/invoices/${invoice.id}`)
        .expect(200);
      expect(response.body).toMatchObject({
        status: 'APROVADA',
        amount: '1500.00',
        cnpj: '12345678000195',
      });
    });

    it('a mensagem é confirmada (ack) e a inbox registra o messageId', async () => {
      const invoice = await createInvoice(3);
      const message = completedMessage(invoice.accessKey);
      await providerReplies(message);

      await consumer.processBatch();

      const [queued] = await prisma.queueMessage.findMany();
      expect(queued.status).toBe('DONE');
      const inbox = await prisma.processedMessage.findMany();
      expect(inbox).toHaveLength(1);
      expect(inbox[0]).toMatchObject({
        messageId: message.messageId,
        invoiceId: invoice.id,
        topic: Topics.ENRICHMENT_COMPLETED,
      });
    });
  });

  describe('rejeição (T3, R3)', () => {
    it('resultado cancelado rejeita e grava o motivo', async () => {
      const invoice = await createInvoice(10);
      await providerReplies(
        completedMessage(invoice.accessKey, { cancelled: true }),
      );

      expect(await consumer.processBatch()).toEqual({
        rejected: 1,
        retried: 0,
      });

      const row = await getInvoice(invoice.id);
      expect(row).toMatchObject({
        status: 'REJEITADA',
        rejectionReason: 'Nota cancelada',
        approvedAt: null,
      });
      expect(row.rejectedAt).not.toBeNull();
    });

    it.each(['cnpj', 'amount', 'issueDate', 'cancelled'] as const)(
      "resultado sem '%s' rejeita, apontando o campo no motivo",
      async (field) => {
        const invoice = await createInvoice(11);
        await providerReplies(
          completedMessageWithout(invoice.accessKey, field),
        );

        expect(await consumer.processBatch()).toEqual({
          rejected: 1,
          retried: 0,
        });

        const row = await getInvoice(invoice.id);
        expect(row.status).toBe('REJEITADA');
        expect(row.rejectionReason).toBe(
          `Payload incompleto: campo '${field}' ausente`,
        );
        expect(row.approvedAt).toBeNull();
      },
    );

    it.each([
      ['null', null],
      ['vazio', ''],
    ])('campo %s conta como ausente', async (_name, value) => {
      const invoice = await createInvoice(12);
      await providerReplies(
        completedMessage(invoice.accessKey, { cnpj: value }),
      );

      await consumer.processBatch();

      const row = await getInvoice(invoice.id);
      expect(row.status).toBe('REJEITADA');
      expect(row.rejectionReason).toContain("campo 'cnpj' ausente");
    });

    it('cancelada e incompleta ao mesmo tempo: o motivo lista tudo', async () => {
      const invoice = await createInvoice(13);
      await providerReplies(
        completedMessage(invoice.accessKey, {
          cancelled: true,
          cnpj: null,
          amount: null,
        }),
      );

      await consumer.processBatch();

      const row = await getInvoice(invoice.id);
      expect(row.rejectionReason).toBe(
        "Nota cancelada; Payload incompleto: campo 'cnpj' ausente; Payload incompleto: campo 'amount' ausente",
      );
    });

    it('valor inválido rejeita (e nada do resultado é gravado na nota)', async () => {
      const invoice = await createInvoice(14);
      await providerReplies(
        completedMessage(invoice.accessKey, { amount: '0.00' }),
      );

      await consumer.processBatch();

      const row = await getInvoice(invoice.id);
      expect(row).toMatchObject({
        status: 'REJEITADA',
        rejectionReason: "Campo 'amount' inválido",
        cnpj: null,
        amount: null,
      });
    });
  });

  describe('a mensagem de volta não cria nota (R4)', () => {
    it('chave inexistente: confirma a mensagem e não grava nada', async () => {
      await providerReplies(completedMessage(generateAccessKey(999)));

      const summary = await consumer.processBatch();

      expect(summary).toEqual({ unknown_key: 1, retried: 0 });
      expect(await prisma.invoice.count()).toBe(0);
      expect(await prisma.processedMessage.count()).toBe(0);
      expect(await prisma.outbox.count()).toBe(0);
      const [queued] = await prisma.queueMessage.findMany();
      expect(queued.status).toBe('DONE');
    });

    it('não afeta outra nota existente', async () => {
      const other = await createInvoice(20);
      await providerReplies(completedMessage(generateAccessKey(998)));

      await consumer.processBatch();

      const row = await getInvoice(other.id);
      expect(row.status).toBe('ANALISE');
      expect(await prisma.invoice.count()).toBe(1);
    });
  });

  describe('a mesma mensagem de volta entregue duas vezes (T5, R6)', () => {
    it('duas cópias na fila (mesmo messageId): a nota muda uma vez só', async () => {
      const invoice = await createInvoice(30);
      const message = completedMessage(invoice.accessKey);
      await providerReplies(message);
      await consumer.processBatch();
      const afterFirst = await getInvoice(invoice.id);

      await providerReplies(message);
      const summary = await consumer.processBatch();

      expect(summary).toEqual({ duplicate: 1, retried: 0 });
      expect(await getInvoice(invoice.id)).toEqual(afterFirst);
      expect(await prisma.processedMessage.count()).toBe(1);
    });

    it('a segunda entrega de um resultado de rejeição também não muda nada', async () => {
      const invoice = await createInvoice(31);
      const message = completedMessage(invoice.accessKey, { cancelled: true });
      await providerReplies(message);
      await consumer.processBatch();
      const afterFirst = await getInvoice(invoice.id);

      await providerReplies(message);
      await consumer.processBatch();

      expect(await getInvoice(invoice.id)).toEqual(afterFirst);
    });

    it('reentrega real: processou, o ack não chegou, a fila entrega de novo e nada muda', async () => {
      const invoice = await createInvoice(32);
      await providerReplies(completedMessage(invoice.accessKey));

      // Consumidor processa e commita, mas cai antes do ack.
      const [first] = await queue.claim(Topics.ENRICHMENT_COMPLETED, 1);
      expect((await processResult.execute(first.payload)).outcome).toBe(
        'approved',
      );
      const afterFirst = await getInvoice(invoice.id);
      await expireLock(prisma, first.id);

      const summary = await consumer.processBatch();

      expect(summary).toEqual({ duplicate: 1, retried: 0 });
      expect(await getInvoice(invoice.id)).toEqual(afterFirst);
      const [queued] = await prisma.queueMessage.findMany();
      expect(queued).toMatchObject({ status: 'DONE', attempts: 2 });
      expect(await prisma.processedMessage.count()).toBe(1);
    });

    it('duas entregas simultâneas da mesma mensagem: uma aplica, a outra é duplicada', async () => {
      const invoice = await createInvoice(33);
      const message = completedMessage(invoice.accessKey);

      const outcomes = await Promise.all([
        processResult.execute(message),
        processResult.execute(message),
        processResult.execute(message),
      ]);

      const names = outcomes.map((o) => o.outcome).sort();
      expect(names).toEqual(['approved', 'duplicate', 'duplicate']);
      expect(await prisma.processedMessage.count()).toBe(1);
      expect((await getInvoice(invoice.id)).status).toBe('APROVADA');
    });
  });

  describe('estados finais são imutáveis (D3)', () => {
    it('resultado diferente para nota já APROVADA é ignorado, sem alterar a nota', async () => {
      const invoice = await createInvoice(40);
      await providerReplies(completedMessage(invoice.accessKey));
      await consumer.processBatch();
      const approved = await getInvoice(invoice.id);

      const contradictory = completedMessage(invoice.accessKey, {
        cancelled: true,
      });
      await providerReplies(contradictory);
      const summary = await consumer.processBatch();

      expect(summary).toEqual({ already_decided: 1, retried: 0 });
      expect(await getInvoice(invoice.id)).toEqual(approved);
      // A mensagem é registrada: uma reentrega dela será "duplicada", não "contraditória".
      expect(await prisma.processedMessage.count()).toBe(2);
    });

    it('um resultado completo depois de uma rejeição NÃO reabre a nota', async () => {
      const invoice = await createInvoice(41);
      await providerReplies(completedMessageWithout(invoice.accessKey, 'cnpj'));
      await consumer.processBatch();
      const rejected = await getInvoice(invoice.id);
      expect(rejected.status).toBe('REJEITADA');

      await providerReplies(completedMessage(invoice.accessKey));
      const summary = await consumer.processBatch();

      expect(summary).toEqual({ already_decided: 1, retried: 0 });
      expect(await getInvoice(invoice.id)).toEqual(rejected);
    });

    it('duas mensagens diferentes ao mesmo tempo: só a primeira decide', async () => {
      const invoice = await createInvoice(42);

      const outcomes = await Promise.all([
        processResult.execute(completedMessage(invoice.accessKey)),
        processResult.execute(
          completedMessage(invoice.accessKey, { cancelled: true }),
        ),
      ]);

      const names = outcomes.map((o) => o.outcome);
      expect(names.filter((n) => n === 'already_decided')).toHaveLength(1);
      expect(
        names.filter((n) => n === 'approved' || n === 'rejected'),
      ).toHaveLength(1);
      const row = await getInvoice(invoice.id);
      expect(['APROVADA', 'REJEITADA']).toContain(row.status);
      expect(await prisma.processedMessage.count()).toBe(2);
    });
  });

  describe('lock da nota durante a decisão', () => {
    /** Espera (sem dormir às cegas) até algum backend ficar bloqueado em lock. */
    const waitForLockWait = async (): Promise<void> => {
      for (let i = 0; i < 250; i++) {
        const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database()`;
        if (row.waiting > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('ninguém ficou esperando pelo lock');
    };

    it('espera a decisão em andamento de outra transação e então reconhece a nota como decidida', async () => {
      const invoice = await createInvoice(45);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });

      // Outra transação decide a nota, mas ainda não confirmou.
      const holder = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE invoices
          SET status = 'APROVADA', approved_at = now(), cnpj = '12345678000195',
              amount = 10, issue_date = now(), cancelled = false
          WHERE id = ${invoice.id}::uuid`;
        locked();
        await gate;
      });
      await holding;

      const pending = processResult.execute(
        completedMessage(invoice.accessKey, { cancelled: true }),
      );
      await waitForLockWait();
      release();
      await holder;

      // Com o lock da nota, o consumidor viu a decisão já confirmada e a respeitou.
      expect((await pending).outcome).toBe('already_decided');
      expect((await getInvoice(invoice.id)).status).toBe('APROVADA');
    });
  });

  describe('mensagem malformada vai para a fila morta (D4)', () => {
    it.each([
      [
        'sem messageId',
        {
          type: 'invoice.enrichment.completed',
          version: 1,
          data: { accessKey: 'x' },
        },
      ],
      [
        'messageId que não é UUID',
        {
          messageId: 'abc',
          type: 'invoice.enrichment.completed',
          version: 1,
          data: { accessKey: 'x' },
        },
      ],
      [
        'sem accessKey',
        {
          messageId: randomUUID(),
          type: 'invoice.enrichment.completed',
          version: 1,
          data: {},
        },
      ],
      [
        'tipo errado',
        {
          messageId: randomUUID(),
          type: 'outra.coisa',
          version: 1,
          data: { accessKey: 'x' },
        },
      ],
      ['não é objeto', 'texto solto'],
    ])(
      '%s: DEAD com o motivo, sem reentrega e sem gravar',
      async (_name, payload) => {
        const invoice = await createInvoice(50);
        await providerReplies(payload as object);

        const summary = await consumer.processBatch();

        expect(summary).toEqual({ malformed: 1, retried: 0 });
        const [queued] = await prisma.queueMessage.findMany();
        expect(queued.status).toBe('DEAD');
        expect(queued.lastError).toEqual(expect.any(String));
        expect(queued.attempts).toBe(1);
        expect((await getInvoice(invoice.id)).status).toBe('ANALISE');
        expect(await prisma.processedMessage.count()).toBe(0);
        expect(await consumer.processBatch()).toEqual({ retried: 0 });
      },
    );
  });

  describe('falha inesperada no processamento', () => {
    it('devolve a mensagem à fila com espera e processa na próxima tentativa', async () => {
      const invoice = await createInvoice(60);
      await providerReplies(completedMessage(invoice.accessKey));
      vi.spyOn(processResult, 'execute').mockRejectedValueOnce(
        new Error('banco indisponível'),
      );

      expect(await consumer.processBatch()).toEqual({ retried: 1 });

      const [queued] = await prisma.queueMessage.findMany();
      expect(queued).toMatchObject({ status: 'PENDING', attempts: 1 });
      expect(queued.lastError).toContain('banco indisponível');
      expect((await getInvoice(invoice.id)).status).toBe('ANALISE');

      await skipBackoff(prisma);
      expect(await consumer.processBatch()).toEqual({
        approved: 1,
        retried: 0,
      });
      expect((await getInvoice(invoice.id)).status).toBe('APROVADA');
      expect((await prisma.queueMessage.findFirstOrThrow()).attempts).toBe(2);
    });

    it('falha no meio da transação não deixa a inbox gravada (rollback)', async () => {
      const invoice = await createInvoice(61);
      const message = completedMessage(invoice.accessKey);
      // Falha real no banco: o UPDATE da nota acontece depois do INSERT na inbox.
      await prisma.$executeRawUnsafe(`
        CREATE FUNCTION fail_invoice_update() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'falha simulada'; END $$ LANGUAGE plpgsql`);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER fail_invoice_update BEFORE UPDATE ON invoices
        FOR EACH ROW EXECUTE FUNCTION fail_invoice_update()`);
      try {
        await expect(processResult.execute(message)).rejects.toThrow();
        expect(await prisma.processedMessage.count()).toBe(0);
        expect((await getInvoice(invoice.id)).status).toBe('ANALISE');
      } finally {
        await prisma.$executeRawUnsafe(
          'DROP TRIGGER fail_invoice_update ON invoices',
        );
        await prisma.$executeRawUnsafe('DROP FUNCTION fail_invoice_update()');
      }

      // Sem a inbox gravada, a reentrega consegue aplicar.
      expect((await processResult.execute(message)).outcome).toBe('approved');
    });
  });
});
