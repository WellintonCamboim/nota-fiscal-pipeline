import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { generateAccessKey } from './helpers/access-key.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';

describe('POST /invoices e GET /invoices/:id', () => {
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

  describe('criação da nota e mensagem de ida (T1, R1, R7)', () => {
    it('cria a nota em ANALISE, sem data de aprovação', async () => {
      const accessKey = generateAccessKey(1);

      const res = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey })
        .expect(201);

      expect(res.body).toMatchObject({
        accessKey,
        status: 'ANALISE',
        approvedAt: null,
        rejectedAt: null,
        rejectionReason: null,
        cnpj: null,
        amount: null,
        issueDate: null,
        cancelled: null,
      });
      expect(res.body.id).toEqual(expect.any(String));

      const row = await prisma.invoice.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row.status).toBe('ANALISE');
      expect(row.approvedAt).toBeNull();
    });

    it('grava a mensagem de ida (id da nota + chave) no outbox, na mesma transação', async () => {
      const accessKey = generateAccessKey(2);

      const res = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey })
        .expect(201);

      const outbox = await prisma.outbox.findMany();
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        invoiceId: res.body.id,
        topic: 'invoice.enrichment.requested',
        status: 'PENDING',
        attempts: 0,
      });
      expect(outbox[0].payload).toMatchObject({
        messageId: outbox[0].id,
        type: 'invoice.enrichment.requested',
        version: 1,
        data: { invoiceId: res.body.id, accessKey },
      });
    });

    it('não chama o provedor nem aprova no request: a nota segue em ANALISE', async () => {
      const res = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey: generateAccessKey(3) })
        .expect(201);

      const got = await request(app.getHttpServer())
        .get(`/invoices/${res.body.id}`)
        .expect(200);
      expect(got.body.status).toBe('ANALISE');
      expect(await prisma.queueMessage.count()).toBe(0);
    });
  });

  describe('mesma chave em duas requisições (T4, R5)', () => {
    it('em sequência: 201, depois 200 com a mesma nota e sem nova mensagem de ida', async () => {
      const accessKey = generateAccessKey(10);

      const first = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey })
        .expect(201);
      const second = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey })
        .expect(200);

      expect(second.body).toEqual(first.body);
      expect(await prisma.invoice.count()).toBe(1);
      expect(await prisma.outbox.count()).toBe(1);
    });

    it('simultâneas: exatamente uma cria, as demais recebem a mesma nota', async () => {
      const accessKey = generateAccessKey(11);

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app.getHttpServer()).post('/invoices').send({ accessKey }),
        ),
      );

      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 200)).toHaveLength(9);
      expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
      expect(await prisma.invoice.count()).toBe(1);
      expect(await prisma.outbox.count()).toBe(1);
    });

    it('chaves diferentes geram notas e mensagens diferentes', async () => {
      await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey: generateAccessKey(20) })
        .expect(201);
      await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey: generateAccessKey(21) })
        .expect(201);

      expect(await prisma.invoice.count()).toBe(2);
      expect(await prisma.outbox.count()).toBe(2);
    });
  });

  describe('validação da chave na borda (D4)', () => {
    const valid = generateAccessKey(30);

    it.each([
      ['sem corpo', undefined, 'access_key_missing'],
      ['sem a chave', {}, 'access_key_missing'],
      ['chave não string', { accessKey: 123 }, 'access_key_missing'],
      [
        '43 dígitos',
        { accessKey: valid.slice(1) },
        'access_key_invalid_length',
      ],
      [
        'com letra',
        { accessKey: `A${valid.slice(1)}` },
        'access_key_not_numeric',
      ],
      [
        'DV incorreto',
        { accessKey: `${valid.slice(0, 43)}${(Number(valid[43]) + 1) % 10}` },
        'access_key_invalid_check_digit',
      ],
    ])('responde 400 (%s) e não grava nada', async (_name, body, code) => {
      const res = await request(app.getHttpServer())
        .post('/invoices')
        .send(body)
        .expect(400);

      expect(res.body.code).toBe(code);
      expect(res.body.message).toEqual(expect.any(String));
      expect(await prisma.invoice.count()).toBe(0);
      expect(await prisma.outbox.count()).toBe(0);
    });
  });

  describe('GET /invoices/:id', () => {
    it('devolve a nota', async () => {
      const created = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey: generateAccessKey(40) })
        .expect(201);

      const res = await request(app.getHttpServer())
        .get(`/invoices/${created.body.id}`)
        .expect(200);
      expect(res.body).toEqual(created.body);
    });

    it('404 para nota inexistente', async () => {
      const res = await request(app.getHttpServer())
        .get('/invoices/00000000-0000-4000-8000-000000000000')
        .expect(404);
      expect(res.body.code).toBe('invoice_not_found');
    });

    it('400 para id que não é UUID', async () => {
      await request(app.getHttpServer()).get('/invoices/abc').expect(400);
    });
  });
});
