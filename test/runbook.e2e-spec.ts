import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Topics } from '../src/application/messages/topics.js';
import type { MessageQueue } from '../src/application/ports/message-queue.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import type { OutboxRelay } from '../src/interfaces/workers/outbox-relay.js';
import type { ResultConsumer } from '../src/interfaces/workers/result-consumer.js';
import type { SimulatedProvider } from '../src/simulated-provider/simulated-provider.js';
import { realisticAccessKey } from './helpers/access-key.js';
import {
  createTestApp,
  expireLock,
  resetDatabase,
} from './helpers/test-app.js';

/**
 * O roteiro operacional do README (as consultas SQL) é executado aqui, contra o esquema
 * real e com dados de verdade. Se uma coluna for renomeada, ou uma consulta ficar errada,
 * o README deixaria de funcionar: este teste falha antes.
 */
const ROOT = resolve(import.meta.dirname, '..');
const PLACEHOLDER = '00000000-0000-4000-8000-000000000000';
const SENSITIVE_COLUMNS = [
  'cnpj',
  'amount',
  'issue_date',
  'access_key',
  'accesskey',
];

const sqlBlocks = (file: string): string[] => {
  const text = readFileSync(resolve(ROOT, file), 'utf8');
  const start = text.search(/^## (Observabilidade|Observability)$/m);
  const section = text.slice(start, text.indexOf('\n## ', start + 5));
  return [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) =>
    m[1].trim(),
  );
};

describe('Roteiro operacional do README (consultas SQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: MessageQueue;
  let relay: OutboxRelay;
  let consumer: ResultConsumer;
  let provider: SimulatedProvider;
  let approvedId: string;

  const run = async (sql: string) =>
    prisma.$queryRawUnsafe<Record<string, unknown>[]>(
      sql.replaceAll(PLACEHOLDER, approvedId),
    );
  const find = (blocks: string[], fragment: string): string => {
    const sql = blocks.find((b) => b.includes(fragment));
    if (!sql)
      throw new Error(`consulta com "${fragment}" não encontrada no README`);
    return sql;
  };

  beforeAll(async () => {
    ({ app, prisma, queue, relay, consumer, provider } = await createTestApp());
    await resetDatabase(prisma);
    const create = async (key: string) =>
      (
        await request(app.getHttpServer())
          .post('/invoices')
          .send({ accessKey: key })
          .expect(201)
      ).body.id as string;

    approvedId = await create(realisticAccessKey(1, 1)); // aprovada
    await create(realisticAccessKey(7, 2)); // cancelada -> rejeitada
    await create(realisticAccessKey(8, 3)); // incompleta -> rejeitada
    const silentId = await create(realisticAccessKey(9, 4)); // o provedor não responde
    await relay.processBatch();
    await provider.processBatch();
    await consumer.processBatch();

    // Uma nota parada em análise há 10 minutos.
    await prisma.$executeRaw`UPDATE invoices SET created_at = now() - interval '10 minutes' WHERE id = ${silentId}::uuid`;
    // Uma mensagem malformada vai para a fila morta.
    await queue.publish({
      topic: Topics.ENRICHMENT_COMPLETED,
      payload: { messageId: 'nao-e-uuid' },
    });
    await consumer.processBatch();
    // Uma mensagem do outbox que falhou ao publicar e aguarda nova tentativa.
    const failedId = await create(realisticAccessKey(1, 5));
    vi.spyOn(queue, 'publish').mockRejectedValueOnce(
      new Error('broker fora do ar'),
    );
    await relay.processBatch();
    vi.restoreAllMocks();
    // Uma mensagem pega por um consumidor que "morreu" (trava vencida).
    await queue.publish({ topic: 'test.topic', payload: {} });
    const [claimed] = await queue.claim('test.topic', 1);
    await expireLock(prisma, claimed.id);
    expect(failedId).toBeDefined();
  });

  afterAll(async () => {
    await app.close();
  });

  const files = ['README.md', 'README.en.md'];

  it.each(files)(
    '[%s] toda consulta é só de leitura (SELECT) e executa sem erro no esquema real',
    async (file) => {
      const blocks = sqlBlocks(file);

      expect(blocks.length).toBeGreaterThanOrEqual(8);
      for (const sql of blocks) {
        expect(sql, 'o roteiro só pode ter consultas').toMatch(/^SELECT/i);
        expect(sql).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT)\b/i,
        );
        await expect(run(sql)).resolves.toBeInstanceOf(Array);
      }
    },
  );

  it.each(files)(
    '[%s] nenhuma consulta devolve CNPJ, valor, data de emissão nem a chave',
    async (file) => {
      for (const sql of sqlBlocks(file)) {
        const rows = await run(sql);
        for (const row of rows) {
          for (const column of Object.keys(row)) {
            expect(
              SENSITIVE_COLUMNS,
              `coluna sensível "${column}" em: ${sql.slice(0, 50)}`,
            ).not.toContain(column.toLowerCase());
          }
        }
      }
    },
  );

  describe.each(files)(
    '[%s] cada consulta responde à pergunta que o README promete',
    (file) => {
      const blocks = sqlBlocks(file);

      it('notas por estado', async () => {
        const rows = await run(find(blocks, 'GROUP BY status'));
        const byStatus = Object.fromEntries(
          rows.map((r) => [r.status, Number(r.count)]),
        );
        expect(byStatus).toMatchObject({
          // aprovada (1); cancelada e incompleta (2 rejeitadas); em análise: a silenciosa
          // e a nota cujo outbox falhou ao publicar (2).
          APROVADA: 1,
          REJEITADA: 2,
          ANALISE: 2,
        });
      });

      it('notas paradas em análise há mais de 5 minutos (só a de 10 minutos)', async () => {
        const rows = await run(find(blocks, "interval '5 minutes'"));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ outbox: 'PUBLISHED', attempts: 1 });
      });

      it('fila morta, com o motivo', async () => {
        const rows = await run(find(blocks, "status = 'DEAD'"));
        expect(rows).toHaveLength(1);
        expect(String(rows[0].last_error)).toContain('messageId');
      });

      it('situação do outbox', async () => {
        const rows = await run(find(blocks, 'GROUP BY status;'));
        expect(
          rows.map((r) => String(r.status)).sort((x, y) => x.localeCompare(y)),
        ).toEqual(['PENDING', 'PUBLISHED']);
      });

      it('outbox que falhou ao publicar', async () => {
        const rows = await run(
          find(blocks, "status = 'PENDING' AND attempts > 0"),
        );
        expect(rows).toHaveLength(1);
        expect(String(rows[0].last_error)).toContain('broker fora do ar');
      });

      it('fila com a trava vencida', async () => {
        const rows = await run(
          find(blocks, "status = 'PROCESSING' AND locked_until < now()"),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ topic: 'test.topic', attempts: 1 });
      });

      it('motivos de rejeição', async () => {
        const rows = await run(find(blocks, 'GROUP BY rejection_reason'));
        expect(
          rows
            .map((r) => String(r.rejection_reason))
            .sort((x, y) => x.localeCompare(y)),
        ).toEqual([
          'Nota cancelada',
          "Payload incompleto: campo 'cnpj' ausente",
        ]);
      });

      it('linha do tempo de uma nota, em ordem', async () => {
        const rows = await run(find(blocks, 'UNION ALL'));
        expect(rows.map((r) => r.evento)).toEqual([
          'criada',
          'mensagem de ida PUBLISHED',
          'resultado aplicado',
          'decidida APROVADA',
        ]);
        const times = rows.map((r) => (r.quando as Date).getTime());
        expect([...times].sort((a, b) => a - b)).toEqual(times);
      });
    },
  );
});
