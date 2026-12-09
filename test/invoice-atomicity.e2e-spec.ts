import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import { generateAccessKey } from './helpers/access-key.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';

/**
 * R7: a nota e a mensagem de ida nascem na mesma transação. Se gravar a mensagem
 * falhar, a nota NÃO pode ficar para trás sem mensagem (ela nunca seria enriquecida).
 */
describe('Atomicidade da criação da nota (R7)', () => {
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

  const failOutboxInserts = async () => {
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION fail_outbox_insert() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'falha simulada no outbox'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER fail_outbox_insert BEFORE INSERT ON outbox
      FOR EACH ROW EXECUTE FUNCTION fail_outbox_insert()`);
  };

  const restoreOutbox = async () => {
    await prisma.$executeRawUnsafe('DROP TRIGGER fail_outbox_insert ON outbox');
    await prisma.$executeRawUnsafe('DROP FUNCTION fail_outbox_insert()');
  };

  it('se a gravação da mensagem falha, a nota também não é gravada e o cliente pode tentar de novo', async () => {
    const accessKey = generateAccessKey(1);
    await failOutboxInserts();
    try {
      const failed = await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey });

      expect(failed.status).toBe(500);
      // Sem nota órfã: nenhuma nota sem mensagem.
      expect(await prisma.invoice.count()).toBe(0);
      expect(await prisma.outbox.count()).toBe(0);
    } finally {
      await restoreOutbox();
    }

    // A chave não ficou "queimada": o retry cria a nota e a mensagem normalmente.
    const retry = await request(app.getHttpServer())
      .post('/invoices')
      .send({ accessKey })
      .expect(201);
    expect(retry.body.status).toBe('ANALISE');
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.outbox.count()).toBe(1);
  });

  it('toda nota criada pela API tem exatamente uma mensagem de ida no outbox', async () => {
    for (let n = 100; n < 110; n++) {
      await request(app.getHttpServer())
        .post('/invoices')
        .send({ accessKey: generateAccessKey(n) })
        .expect(201);
    }

    const orphans = await prisma.$queryRaw<{ id: string }[]>`
      SELECT i.id FROM invoices i
      LEFT JOIN outbox o ON o.invoice_id = i.id
      GROUP BY i.id HAVING count(o.id) <> 1`;
    expect(orphans).toEqual([]);
    expect(await prisma.invoice.count()).toBe(10);
  });
});
