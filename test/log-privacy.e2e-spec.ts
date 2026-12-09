import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LogEvents } from '../src/application/log-events.js';
import { buildEnrichmentCompleted } from '../src/application/messages/contracts.js';
import { Topics } from '../src/application/messages/topics.js';
import { ApplyEnrichmentResult } from '../src/application/use-cases/apply-enrichment-result.js';
import type { MessageQueue } from '../src/application/ports/message-queue.js';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import type { OutboxRelay } from '../src/interfaces/workers/outbox-relay.js';
import type { ResultConsumer } from '../src/interfaces/workers/result-consumer.js';
import type { SimulatedProvider } from '../src/simulated-provider/simulated-provider.js';
import { realisticAccessKey } from './helpers/access-key.js';
import {
  createTestApp,
  resetDatabase,
  skipBackoff,
} from './helpers/test-app.js';

/**
 * Privacidade dos logs e do `last_error`: roda TODOS os eventos do sistema e confere que
 * nenhum dado de negócio chega ao log nem ao banco. Os "segredos" abaixo são o que um
 * vazamento carregaria: a chave inteira, o CNPJ do emitente (que está DENTRO da chave),
 * o valor e a data de emissão.
 */
describe('Privacidade: nenhum dado sensível em logs nem em last_error', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: MessageQueue;
  let relay: OutboxRelay;
  let consumer: ResultConsumer;
  let provider: SimulatedProvider;
  let applyResult: ApplyEnrichmentResult;

  const CNPJ = '12345678000195';
  const AMOUNT = '7777.77';
  const ISSUE_DATE = '2031-07-19T12:00:00-03:00';
  const keyApproved = realisticAccessKey(1, 4321); // aprovada pelo provedor (valor 44.21)
  const keySilent = realisticAccessKey(9, 4322);
  const keyOther = realisticAccessKey(1, 4323);
  const keyUnknown = realisticAccessKey(1, 4399);
  const FULL_KEYS = [keyApproved, keySilent, keyOther, keyUnknown];
  /** Tudo o que não pode aparecer. */
  const SECRETS = [
    ...FULL_KEYS,
    CNPJ,
    AMOUNT,
    '2031-07-19',
    '44.21',
    '/home/',
    '/app/',
  ];

  /** Tudo o que a aplicação mandou para o log, em texto. */
  let logged: string[] = [];
  const events = () =>
    new Set(
      logged.flatMap((entry) => {
        const match = entry.match(/"event":"([^"]+)"/);
        return match ? [match[1]] : [];
      }),
    );

  beforeAll(async () => {
    ({ app, prisma, queue, relay, consumer, provider } = await createTestApp());
    applyResult = app.get(ApplyEnrichmentResult);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    vi.restoreAllMocks();
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(
        (...args: unknown[]) => {
          logged.push(JSON.stringify(args));
        },
      );
    }
  });

  const http = () => request(app.getHttpServer());
  const create = (accessKey: string) =>
    http().post('/invoices').send({ accessKey });
  const completed = (accessKey: string, overrides: object = {}) =>
    buildEnrichmentCompleted({
      accessKey,
      cnpj: CNPJ,
      amount: AMOUNT,
      issueDate: ISSUE_DATE,
      cancelled: false,
      ...overrides,
    });
  const publishCompleted = (message: object) =>
    queue.publish({ topic: Topics.ENRICHMENT_COMPLETED, payload: message });

  const dbErrors = async () => {
    const outbox = await prisma.outbox.findMany({
      select: { lastError: true },
    });
    const queued = await prisma.queueMessage.findMany({
      select: { lastError: true },
    });
    return [...outbox, ...queued].map((r) => r.lastError ?? '').join('\n');
  };

  /**
   * `internals: false` libera caminhos de arquivo (`/home/`, `/app/`): a stack de um erro 500 os
   * contém de propósito, para servir ao diagnóstico. Só os campos `error` e `last_error`, que
   * são persistidos, são compactados (testes acima). Dados de negócio nunca são liberados.
   */
  const expectClean = (text: string, where: string, internals = true) => {
    const secrets = internals
      ? SECRETS
      : SECRETS.filter((s) => !s.startsWith('/'));
    for (const secret of secrets) {
      expect(text, `"${secret}" apareceu em ${where}`).not.toContain(secret);
    }
  };

  it('os eventos de negócio (HTTP, consumidor, relay): nada sensível', async () => {
    // invoice.created e invoice.post.idempotent_hit
    await create(keyApproved).expect(201);
    await create(keyApproved).expect(200);
    // invoice.approved (resultado com valor e data distintivos)
    await relay.processBatch();
    await publishCompleted(completed(keyApproved));
    await consumer.processBatch();
    // invoice.result.duplicate (a mesma mensagem de novo) e already_decided (outra, contraditória)
    const message = completed(keyApproved);
    await publishCompleted(message);
    await publishCompleted(message);
    await publishCompleted(completed(keyApproved, { cancelled: true }));
    await consumer.processBatch();
    // invoice.rejected
    await create(keyOther).expect(201);
    await publishCompleted(completed(keyOther, { cancelled: true }));
    await consumer.processBatch();
    // invoice.result.unknown_key: a chave inexistente só pode aparecer mascarada
    await publishCompleted(completed(keyUnknown));
    await consumer.processBatch();
    // invoice.result.malformed: o `type` vem de fora e traz a chave dentro
    await publishCompleted({
      // messageId válido: o parser só chega a olhar o `type` (campo hostil) depois dele.
      messageId: randomUUID(),
      type: `${keyApproved}-${CNPJ}`,
      version: 1,
      data: {},
    });
    await consumer.processBatch();

    const seen = events();
    for (const event of [
      LogEvents.INVOICE_CREATED,
      LogEvents.INVOICE_POST_IDEMPOTENT_HIT,
      LogEvents.INVOICE_APPROVED,
      LogEvents.INVOICE_REJECTED,
      LogEvents.INVOICE_RESULT_DUPLICATE,
      LogEvents.INVOICE_RESULT_ALREADY_DECIDED,
      LogEvents.INVOICE_RESULT_UNKNOWN_KEY,
      LogEvents.INVOICE_RESULT_MALFORMED,
    ]) {
      expect(
        seen,
        `o evento ${event} não foi exercitado (o teste ficaria vazio)`,
      ).toContain(event);
    }
    expectClean(logged.join('\n'), 'um log');
    expectClean(await dbErrors(), 'last_error');
    // A chave desconhecida aparece, mas só mascarada.
    expect(logged.join('\n')).toContain(`…${keyUnknown.slice(-8)}`);
  });

  it('o provedor simulado (respondeu, ignorou, requisição malformada): só a chave mascarada', async () => {
    await create(keyApproved).expect(201);
    await create(keySilent).expect(201);
    await relay.processBatch();
    await provider.processBatch(); // provider.replied e provider.request.ignored
    await queue.publish({
      topic: Topics.ENRICHMENT_REQUESTED,
      payload: {
        messageId: randomUUID(),
        type: `${keyApproved} ${CNPJ}`,
        version: 1,
      },
    });
    await provider.processBatch(); // provider.request.malformed

    const seen = events();
    for (const event of [
      LogEvents.PROVIDER_REPLIED,
      LogEvents.PROVIDER_REQUEST_IGNORED,
      LogEvents.PROVIDER_REQUEST_MALFORMED,
    ]) {
      expect(seen).toContain(event);
    }
    expectClean(logged.join('\n'), 'um log');
    expectClean(await dbErrors(), 'last_error');
    expect(logged.join('\n')).toContain(`…${keySilent.slice(-8)}`);
  });

  it('falhas com dados de negócio DENTRO da mensagem de erro: log e last_error saem redigidos', async () => {
    // Só dados com formato fixo (chave de 44 dígitos, CNPJ de 14) podem ser redigidos em texto livre.
    // Um valor monetário solto num texto de erro não tem padrão detectável: o código nunca o interpola.
    const leaky = `falha ao processar ${keyApproved} do emitente ${CNPJ}`;
    await create(keyApproved).expect(201);

    // outbox.publish_failed: o broker devolve um erro que cita a chave e o CNPJ
    vi.spyOn(queue, 'publish').mockRejectedValueOnce(new Error(leaky));
    await relay.processBatch();
    // invoice.result.processing_failed: o caso de uso falha citando a chave e o CNPJ
    await publishCompleted(completed(keyApproved));
    vi.spyOn(applyResult, 'execute').mockRejectedValueOnce(new Error(leaky));
    await consumer.processBatch();
    await skipBackoff(prisma);
    // provider.request.failed: o provedor falha ao responder
    await relay.processBatch();
    vi.spyOn(queue, 'publish').mockRejectedValueOnce(new Error(leaky));
    await provider.processBatch();

    const seen = events();
    for (const event of [
      LogEvents.OUTBOX_PUBLISH_FAILED,
      LogEvents.INVOICE_RESULT_PROCESSING_FAILED,
      LogEvents.PROVIDER_REQUEST_FAILED,
    ]) {
      expect(seen).toContain(event);
    }
    const errors = await dbErrors();
    expect(errors).toContain('[chave-omitida]'); // o erro foi gravado, mas redigido
    expectClean(logged.join('\n'), 'um log');
    expectClean(errors, 'last_error');
    expect(`${logged.join('\n')}${errors}`).not.toContain(AMOUNT);
  });

  it('uma violação REAL de restrição no banco: sem caminho de arquivo, sem trecho de código, sem a linha da tabela', async () => {
    await create(keyApproved).expect(201);
    // A aprovação (valor 7777.77) vai violar esta restrição de verdade.
    await prisma.$executeRawUnsafe(
      'ALTER TABLE invoices ADD CONSTRAINT zz_valor_pequeno CHECK (amount IS NULL OR amount < 1)',
    );
    await relay.processBatch();
    await publishCompleted(completed(keyApproved));

    await consumer.processBatch(); // processing_failed → nack → last_error

    const [row] = await prisma.queueMessage.findMany({
      where: { topic: Topics.ENRICHMENT_COMPLETED },
    });
    expect(row.lastError).toContain('zz_valor_pequeno'); // o diagnóstico útil continua
    expect(row.lastError).toContain('23514');
    expect(row.lastError).not.toMatch(
      /\n|→|\.ts:\d+|\.js:\d+|Failing row|saveDecision/,
    );
    expectClean(
      `${row.lastError}\n${logged.join('\n')}`,
      'o erro de constraint',
    );
  });

  it('erro inesperado no HTTP (500) e /health sem banco: resposta genérica e log redigido', async () => {
    const leaky = `chave ${keyApproved} cnpj ${CNPJ}`;
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION zz_falha() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'falha com ${leaky}'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER zz_falha BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION zz_falha()',
    );
    try {
      const res = await create(keyApproved);
      expect(res.status).toBe(500);
      expectClean(res.text, 'a resposta HTTP');
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER zz_falha ON outbox');
      await prisma.$executeRawUnsafe('DROP FUNCTION zz_falha()');
    }
    // health.database_unreachable
    vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error(leaky));
    await http().get('/health').expect(503);

    expect(events()).toContain(LogEvents.HTTP_UNHANDLED_ERROR);
    expect(events()).toContain(LogEvents.HEALTH_DATABASE_UNREACHABLE);
    expectClean(
      logged.join('\n'),
      'um log (inclui a stack, que pode ter caminhos)',
      false,
    );
  });

  it('todo evento do catálogo foi exercitado por algum teste de privacidade', () => {
    // Guarda contra um evento novo entrar no catálogo sem ser coberto aqui (ver os testes acima).
    const covered = new Set<string>([
      LogEvents.INVOICE_CREATED,
      LogEvents.INVOICE_POST_IDEMPOTENT_HIT,
      LogEvents.INVOICE_APPROVED,
      LogEvents.INVOICE_REJECTED,
      LogEvents.INVOICE_RESULT_DUPLICATE,
      LogEvents.INVOICE_RESULT_ALREADY_DECIDED,
      LogEvents.INVOICE_RESULT_UNKNOWN_KEY,
      LogEvents.INVOICE_RESULT_MALFORMED,
      LogEvents.INVOICE_RESULT_PROCESSING_FAILED,
      LogEvents.OUTBOX_PUBLISH_FAILED,
      LogEvents.PROVIDER_REPLIED,
      LogEvents.PROVIDER_REQUEST_IGNORED,
      LogEvents.PROVIDER_REQUEST_MALFORMED,
      LogEvents.PROVIDER_REQUEST_FAILED,
      LogEvents.HTTP_UNHANDLED_ERROR,
      LogEvents.HEALTH_DATABASE_UNREACHABLE,
    ]);

    expect([...covered].sort()).toEqual(Object.values(LogEvents).sort());
  });
});
