import type { INestApplication } from '@nestjs/common';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import { generateAccessKey } from './helpers/access-key.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';

/**
 * O banco é a última linha de defesa: mesmo que o código erre, estados e dados
 * incoerentes não entram. Cada caso fala direto com o PostgreSQL, sem passar pelo domínio.
 */
describe('Restrições do banco (última linha de defesa)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const KEY = generateAccessKey(1);
  const OTHER_KEY = generateAccessKey(2);
  const MESSAGE_ID = '00000000-0000-4000-8000-000000000001';

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  const sql = (statement: string) => prisma.$executeRawUnsafe(statement);
  const insertInvoice = (key = KEY) =>
    sql(`INSERT INTO invoices (access_key) VALUES ('${key}')`);

  const APPROVED = `status = 'APROVADA', approved_at = now(), cnpj = '12345678000195',
    amount = 1500.00, issue_date = now(), cancelled = false`;

  describe('nota (R1, R2, R3, R5)', () => {
    it('nasce em ANALISE, sem datas de decisão nem motivo (R1)', async () => {
      await insertInvoice();
      const [row] = await prisma.invoice.findMany();
      expect(row).toMatchObject({
        status: 'ANALISE',
        approvedAt: null,
        rejectedAt: null,
        rejectionReason: null,
      });
    });

    it('a mesma chave não gera duas notas (R5)', async () => {
      await insertInvoice();
      await expect(insertInvoice()).rejects.toThrow(
        /invoices_access_key_key|duplicate key/,
      );
      expect(await prisma.invoice.count()).toBe(1);
    });

    it('ON CONFLICT DO NOTHING devolve zero linhas, sem erro', async () => {
      await insertInvoice();
      const affected = await sql(
        `INSERT INTO invoices (access_key) VALUES ('${KEY}') ON CONFLICT (access_key) DO NOTHING`,
      );
      expect(affected).toBe(0);
    });

    it.each([
      [
        'chave com 43 dígitos',
        `INSERT INTO invoices (access_key) VALUES ('${KEY.slice(1)}')`,
        'invoices_access_key_format',
      ],
      [
        'chave com letra',
        `INSERT INTO invoices (access_key) VALUES ('A${KEY.slice(1)}')`,
        'invoices_access_key_format',
      ],
    ])('rejeita %s', async (_name, statement, constraint) => {
      await expect(sql(statement)).rejects.toThrow(new RegExp(constraint));
    });

    describe('coerência entre estado e campos', () => {
      beforeEach(async () => {
        await insertInvoice();
      });

      it.each([
        ['APROVADA sem approved_at', `UPDATE invoices SET status = 'APROVADA'`],
        [
          'APROVADA com cancelled = true',
          `UPDATE invoices SET status = 'APROVADA', approved_at = now(), cnpj = '12345678000195', amount = 10, issue_date = now(), cancelled = true`,
        ],
        [
          'APROVADA sem CNPJ',
          `UPDATE invoices SET status = 'APROVADA', approved_at = now(), amount = 10, issue_date = now(), cancelled = false`,
        ],
        [
          'APROVADA sem valor',
          `UPDATE invoices SET status = 'APROVADA', approved_at = now(), cnpj = '12345678000195', issue_date = now(), cancelled = false`,
        ],
        [
          'APROVADA sem data de emissão',
          `UPDATE invoices SET status = 'APROVADA', approved_at = now(), cnpj = '12345678000195', amount = 10, cancelled = false`,
        ],
        [
          'REJEITADA sem motivo',
          `UPDATE invoices SET status = 'REJEITADA', rejected_at = now()`,
        ],
        [
          'REJEITADA sem rejected_at',
          `UPDATE invoices SET status = 'REJEITADA', rejection_reason = 'x'`,
        ],
        ['ANALISE com approved_at', `UPDATE invoices SET approved_at = now()`],
        ['ANALISE com motivo', `UPDATE invoices SET rejection_reason = 'x'`],
      ])('rejeita %s', async (_name, statement) => {
        await expect(sql(statement)).rejects.toThrow(
          /invoices_status_consistent/,
        );
      });

      it('aceita APROVADA completa e REJEITADA com motivo', async () => {
        await sql(`UPDATE invoices SET ${APPROVED}`);
        await insertInvoice(OTHER_KEY);
        await sql(
          `UPDATE invoices SET status = 'REJEITADA', rejected_at = now(), rejection_reason = 'Nota cancelada' WHERE access_key = '${OTHER_KEY}'`,
        );
        const statuses = (
          await prisma.invoice.findMany({ orderBy: { createdAt: 'asc' } })
        ).map((i) => i.status);
        expect(statuses).toEqual(['APROVADA', 'REJEITADA']);
      });

      it.each([
        [
          'valor zero',
          `UPDATE invoices SET amount = 0`,
          'invoices_amount_positive',
        ],
        [
          'valor negativo',
          `UPDATE invoices SET amount = -1`,
          'invoices_amount_positive',
        ],
        [
          'CNPJ com 13 dígitos',
          `UPDATE invoices SET cnpj = '1234567800019'`,
          'invoices_cnpj_format',
        ],
        [
          'CNPJ com letra',
          `UPDATE invoices SET cnpj = '1234567800019A'`,
          'invoices_cnpj_format',
        ],
      ])('rejeita %s', async (_name, statement, constraint) => {
        await expect(sql(statement)).rejects.toThrow(new RegExp(constraint));
      });
    });
  });

  describe('outbox, fila e inbox', () => {
    it('o outbox só aceita mensagem de nota que existe (FK)', async () => {
      await expect(
        sql(
          `INSERT INTO outbox (invoice_id, topic, payload) VALUES (gen_random_uuid(), 't', '{}')`,
        ),
      ).rejects.toThrow(/outbox_invoice_id_fkey|foreign key/);
    });

    it('contagem de tentativas nunca é negativa (outbox e fila)', async () => {
      await insertInvoice();
      await expect(
        sql(
          `INSERT INTO outbox (invoice_id, topic, payload, attempts) SELECT id, 't', '{}', -1 FROM invoices`,
        ),
      ).rejects.toThrow(/outbox_attempts_non_negative/);
      await expect(
        sql(
          `INSERT INTO queue_messages (topic, payload, attempts) VALUES ('t', '{}', -1)`,
        ),
      ).rejects.toThrow(/queue_messages_attempts_non_negative/);
    });

    it('a inbox não aceita o mesmo messageId duas vezes (R6)', async () => {
      await insertInvoice();
      const insert = `INSERT INTO processed_messages (message_id, topic, invoice_id)
        SELECT '${MESSAGE_ID}', 't', id FROM invoices`;
      await sql(insert);
      await expect(sql(insert)).rejects.toThrow(
        /processed_messages_pkey|duplicate key/,
      );
    });

    it('a inbox só registra mensagem de nota que existe (FK)', async () => {
      await expect(
        sql(
          `INSERT INTO processed_messages (message_id, topic, invoice_id) VALUES ('${MESSAGE_ID}', 't', gen_random_uuid())`,
        ),
      ).rejects.toThrow(/processed_messages_invoice_id_fkey|foreign key/);
    });

    it('a fila só aceita os status do enum', async () => {
      await expect(
        sql(
          `INSERT INTO queue_messages (topic, payload, status) VALUES ('t', '{}', 'QUALQUER')`,
        ),
      ).rejects.toThrow(/queue_status|invalid input value/);
    });
  });
});
