import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import { generateAccessKey } from './helpers/access-key.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';

/**
 * Segurança da borda HTTP, com entradas hostis de verdade. Roda com a MESMA
 * configuração que o main.ts aplica em produção (`configureApp`).
 */
describe('Segurança da API', () => {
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
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const post = (body: string | object, contentType = 'application/json') =>
    http()
      .post('/invoices')
      .set('content-type', contentType)
      .send(typeof body === 'string' ? body : JSON.stringify(body));

  describe('cabeçalhos', () => {
    it.each([
      ['uma resposta de sucesso', () => http().get('/health')],
      ['um 404', () => http().get('/nao-existe')],
      ['um 400', () => post({})],
    ])(
      'em %s: não revela o framework e protege o conteúdo',
      async (_name, send) => {
        const res = await send();

        expect(res.headers['x-powered-by']).toBeUndefined();
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['strict-transport-security']).toBeDefined();
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
      },
    );
  });

  describe('tamanho do corpo', () => {
    it('um corpo pequeno e legítimo é aceito e validado', async () => {
      const res = await post({ accessKey: '1'.repeat(9_000) }).expect(400);
      expect(res.body.code).toBe('access_key_invalid_length'); // chegou ao nosso código
    });

    it('um corpo acima do limite (10 KB) é recusado com 413, sem ler o resto', async () => {
      const res = await post({ accessKey: '1'.repeat(11_000) }).expect(413);

      expect(res.body).toEqual({
        code: 'payload_too_large',
        message: 'O corpo da requisição é grande demais',
      });
      expect(await prisma.invoice.count()).toBe(0);
    });
  });

  describe('contrato único de erro: { code, message } e nada além', () => {
    const uuid = '00000000-0000-4000-8000-000000000000';

    it.each([
      ['rota inexistente', () => http().get('/notas'), 404, 'not_found'],
      [
        'método não suportado',
        () => http().delete(`/invoices/${uuid}`),
        404,
        'not_found',
      ],
      [
        'id que não é UUID',
        () => http().get('/invoices/abc'),
        400,
        'invalid_invoice_id',
      ],
      [
        'nota inexistente',
        () => http().get(`/invoices/${uuid}`),
        404,
        'invoice_not_found',
      ],
      ['JSON malformado', () => post('{"accessKey": '), 400, 'bad_request'],
      ['corpo null', () => post('null'), 400, 'bad_request'],
      ['corpo texto solto', () => post('"texto"'), 400, 'bad_request'],
      ['corpo vazio {}', () => post({}), 400, 'access_key_missing'],
      [
        'text/plain',
        () => post({ accessKey: generateAccessKey(1) }, 'text/plain'),
        400,
        'access_key_missing',
      ],
      [
        'chave como array',
        () => post({ accessKey: ['a'] }),
        400,
        'access_key_missing',
      ],
      [
        'chave como objeto estilo NoSQL',
        () => post({ accessKey: { $ne: null } }),
        400,
        'access_key_missing',
      ],
    ])('%s', async (_name, send, status, code) => {
      const res = await send();

      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(Object.keys(res.body).sort()).toEqual(['code', 'message']);
      // Nenhum texto interno de parser, de framework ou de stack.
      expect(JSON.stringify(res.body)).not.toMatch(
        /Unexpected token|SyntaxError|Cannot (GET|DELETE)|Validation failed|\bat \S+\.(ts|js)/,
      );
    });
  });

  describe('entradas hostis', () => {
    it.each([
      ['injeção clássica', "1' OR '1'='1"],
      ['DROP TABLE', "'; DROP TABLE invoices;--aaaaaaaaaaaaaaaaaaaaaaaa"],
      [
        'comentário SQL com 44 caracteres',
        `${'1'.repeat(30)}'--${'1'.repeat(11)}`,
      ],
      ['44 dígitos com aspas no fim', `${'1'.repeat(43)}'`],
      ['espaço no fim (não é "consertada")', `${generateAccessKey(2)} `],
      ['dígitos full-width', '３５２４'.repeat(11)],
      ['caractere nulo', `${'1'.repeat(43)}\u0000`],
      ['unicode exótico', '𝟏'.repeat(44)],
    ])('%s: recusada e nada é gravado', async (_name, accessKey) => {
      const res = await post({ accessKey });

      expect(res.status).toBe(400);
      expect(await prisma.invoice.count()).toBe(0);
      // O banco continua inteiro (nenhuma tabela derrubada).
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name IN ('invoices','outbox','queue_messages','processed_messages')`;
      expect(row.n).toBe(4);
    });

    it('campos que o cliente não pode definir (status, id, datas) são ignorados', async () => {
      const forgedId = '11111111-1111-4111-8111-111111111111';
      const res = await post({
        accessKey: generateAccessKey(3),
        status: 'APROVADA',
        id: forgedId,
        approvedAt: '2020-01-01T00:00:00Z',
        cnpj: '12345678000195',
        amount: '999999.00',
        cancelled: false,
      }).expect(201);

      expect(res.body).toMatchObject({
        status: 'ANALISE',
        approvedAt: null,
        cnpj: null,
        amount: null,
      });
      expect(res.body.id).not.toBe(forgedId);
      const row = await prisma.invoice.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row).toMatchObject({
        status: 'ANALISE',
        approvedAt: null,
        cnpj: null,
      });
    });

    it('poluição de protótipo no JSON não afeta o processo', async () => {
      await post(
        `{"__proto__":{"polluted":"sim"},"constructor":{"prototype":{"polluted":"sim"}},"accessKey":"${generateAccessKey(4)}"}`,
      ).expect(201);

      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
    });
  });

  describe('falha interna não vaza detalhe', () => {
    it('um erro de banco vira 500 genérico; o detalhe fica só no log', async () => {
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      await prisma.$executeRawUnsafe(`
        CREATE FUNCTION fail_outbox_insert() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'SEGREDO-INTERNO falha simulada'; END $$ LANGUAGE plpgsql`);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER fail_outbox_insert BEFORE INSERT ON outbox
        FOR EACH ROW EXECUTE FUNCTION fail_outbox_insert()`);
      try {
        const res = await post({ accessKey: generateAccessKey(5) });

        expect(res.status).toBe(500);
        expect(res.body).toEqual({
          code: 'internal_error',
          message: 'Erro interno do servidor',
        });
        expect(res.text).not.toMatch(
          /SEGREDO|falha simulada|Prisma|trigger|outbox|invoices|postgres/i,
        );
        // O detalhe existe, mas só para quem opera o serviço.
        const logged = errorLog.mock.calls
          .map((c) => JSON.stringify(c[0]))
          .join('\n');
        expect(logged).toContain('http.unhandled_error');
        expect(logged).toContain('SEGREDO-INTERNO');
      } finally {
        await prisma.$executeRawUnsafe(
          'DROP TRIGGER fail_outbox_insert ON outbox',
        );
        await prisma.$executeRawUnsafe('DROP FUNCTION fail_outbox_insert()');
      }
    });
  });
});
