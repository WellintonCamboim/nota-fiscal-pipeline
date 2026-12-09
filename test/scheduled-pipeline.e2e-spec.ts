import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import { realisticAccessKey } from './helpers/access-key.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';

// Os workers só leem a configuração ao nascer: ligar ANTES de criar a aplicação.
process.env.WORKERS_ENABLED = 'true';
process.env.SIMULATED_PROVIDER = 'true';
process.env.WORKER_INTERVAL_MS = '50';

/**
 * Nos outros testes os workers ficam desligados e cada rodada é chamada à mão.
 * Aqui eles rodam sozinhos, por intervalo, como no docker compose: o cliente só
 * faz o POST e a nota é decidida sem ninguém chamar nada.
 */
describe('Pipeline rodando sozinho (workers ligados)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  /** Espera a nota sair de ANALISE. Orçamento largo para absorver máquina lenta. */
  const waitForDecision = async (id: string, budgetMs = 15_000) => {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      const res = await request(app.getHttpServer()).get(`/invoices/${id}`);
      if (res.body.status !== 'ANALISE' || Date.now() > deadline)
        return res.body;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const post = async (accessKey: string) =>
    (
      await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey })
        .expect(201)
    ).body as { id: string; status: string };

  it('aprova sozinha: o POST devolve ANALISE e, pouco depois, a nota está APROVADA', async () => {
    const created = await post(realisticAccessKey(1, 1));
    expect(created.status).toBe('ANALISE');

    const decided = await waitForDecision(created.id);

    expect(decided).toMatchObject({
      status: 'APROVADA',
      cnpj: '12345678000195',
    });
    expect(decided.approvedAt).not.toBeNull();
  });

  it('rejeita sozinha uma nota cancelada', async () => {
    const created = await post(realisticAccessKey(7, 2));

    const decided = await waitForDecision(created.id);

    expect(decided).toMatchObject({
      status: 'REJEITADA',
      rejectionReason: 'Nota cancelada',
    });
  });

  it('resposta duplicada: a nota é decidida uma vez e o pipeline termina em silêncio', async () => {
    const created = await post(realisticAccessKey(6, 3));

    const decided = await waitForDecision(created.id);
    expect(decided.status).toBe('APROVADA');

    // Deixa os workers consumirem a cópia duplicada e confere que nada mudou.
    for (let i = 0; i < 100; i++) {
      const pending = await prisma.queueMessage.count({
        where: { status: { in: ['PENDING', 'PROCESSING'] } },
      });
      if (pending === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await prisma.processedMessage.count()).toBe(1);
    const row = await prisma.invoice.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.approvedAt?.toISOString()).toBe(decided.approvedAt);
  });

  it('provedor silencioso: a nota fica em ANALISE e os workers seguem de pé', async () => {
    const silent = await post(realisticAccessKey(9, 4));
    const approved = await post(realisticAccessKey(1, 5));

    expect((await waitForDecision(approved.id)).status).toBe('APROVADA');
    const row = await prisma.invoice.findUniqueOrThrow({
      where: { id: silent.id },
    });
    expect(row.status).toBe('ANALISE');
  });
});
