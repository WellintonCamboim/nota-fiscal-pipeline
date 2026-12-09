import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../src/infrastructure/persistence/prisma.service.js';
import type { OutboxRelay } from '../src/interfaces/workers/outbox-relay.js';
import type { ResultConsumer } from '../src/interfaces/workers/result-consumer.js';
import type { SimulatedProvider } from '../src/simulated-provider/simulated-provider.js';
import { generateAccessKey } from './helpers/access-key.js';
import {
  documentedResponses,
  examplesOf,
  jsonOf,
  operationOf,
  schemaNamed,
  spec,
  validatorFor,
} from './helpers/openapi.js';
import { createTestApp, resetDatabase } from './helpers/test-app.js';

/**
 * Teste de CONTRATO: a documentação (docs/openapi.yaml) não pode mentir. Cada exemplo documentado é
 * executado contra a API real, e as respostas reais precisam obedecer aos esquemas e, nos erros,
 * ter exatamente o texto do exemplo.
 */
describe('Contrato: as respostas reais obedecem a docs/openapi.yaml', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let relay: OutboxRelay;
  let consumer: ResultConsumer;
  let provider: SimulatedProvider;
  const exercised = new Set<string>();

  beforeAll(async () => {
    ({ app, prisma, relay, consumer, provider } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());

  /** Confere a resposta contra o que a especificação documenta para (método, caminho, status). */
  const conforms = (
    res: request.Response,
    method: string,
    path: string,
  ): void => {
    const status = String(res.status);
    const documented = documentedResponses().find(
      (r) => r.method === method && r.path === path && r.status === status,
    );
    expect(
      documented,
      `${method} ${path} respondeu ${status}, e a especificação não documenta esse status`,
    ).toBeDefined();
    exercised.add(`${method} ${path} ${status}`);
    const schema = jsonOf(documented!.response)?.schema;
    expect(schema, `${method} ${path} ${status}: sem esquema`).toBeDefined();
    const validate = validatorFor(schema!);
    expect(
      validate(res.body),
      `${method} ${path} ${status}: ${JSON.stringify(validate.errors)}`,
    ).toBe(true);
  };

  const createExamples = examplesOf(
    operationOf('POST', '/invoices').requestBody?.content['application/json'],
  );

  describe('POST /invoices com cada exemplo de requisição documentado', () => {
    // O que a descrição de cada exemplo promete.
    const expected: Record<string, { status: string; reason?: string }> = {
      aprovada: { status: 'APROVADA' },
      duplicada: { status: 'APROVADA' },
      cancelada: { status: 'REJEITADA', reason: 'Nota cancelada' },
      incompleta: {
        status: 'REJEITADA',
        reason: "Payload incompleto: campo 'cnpj' ausente",
      },
      silenciosa: { status: 'ANALISE' },
    };

    it('os exemplos documentados são exatamente os que este teste conhece', () => {
      expect(Object.keys(createExamples).sort()).toEqual(
        Object.keys(expected).sort(),
      );
    });

    it.each(Object.entries(createExamples))(
      'exemplo "%s": 201, 200 no retry e o resultado prometido',
      async (name, body) => {
        const created = await http()
          .post('/invoices')
          .send(body as object);
        expect(created.status).toBe(201);
        conforms(created, 'POST', '/invoices');
        expect(created.body.status).toBe('ANALISE'); // a nota nasce em análise

        const again = await http()
          .post('/invoices')
          .send(body as object);
        expect(again.status).toBe(200);
        conforms(again, 'POST', '/invoices');
        expect(again.body.id).toBe(created.body.id);

        await relay.processBatch();
        await provider.processBatch();
        await consumer.processBatch();

        const got = await http().get(`/invoices/${created.body.id}`);
        expect(got.status).toBe(200);
        conforms(got, 'GET', '/invoices/{id}');
        expect(got.body.status).toBe(expected[name].status);
        if (expected[name].reason)
          expect(got.body.rejectionReason).toBe(expected[name].reason);
      },
    );

    it('a nota devolvida tem exatamente os campos do esquema (nenhum a mais, nenhum a menos)', async () => {
      const created = await http()
        .post('/invoices')
        .send({ accessKey: generateAccessKey(1) })
        .expect(201);
      const documented = Object.keys(
        spec.components.schemas.Invoice.properties as object,
      ).sort();

      expect(Object.keys(created.body).sort()).toEqual(documented);
    });
  });

  describe('erros: o texto real é idêntico ao do exemplo documentado', () => {
    const exampleOf = (
      method: string,
      path: string,
      status: string,
      name?: string,
    ): unknown => {
      const response = documentedResponses().find(
        (r) => r.method === method && r.path === path && r.status === status,
      );
      const examples = examplesOf(jsonOf(response!.response));
      return name ? examples[name] : Object.values(examples)[0];
    };
    const validKey = generateAccessKey(7);
    const wrongCheckDigit = `${validKey.slice(0, 43)}${(Number(validKey[43]) + 1) % 10}`;

    const postCases: [string, () => request.Test][] = [
      ['chaveAusente', () => http().post('/invoices').send({})],
      ['chaveCurta', () => http().post('/invoices').send({ accessKey: '123' })],
      [
        'chaveNaoNumerica',
        () =>
          http()
            .post('/invoices')
            .send({ accessKey: `${validKey.slice(0, 43)}A` }),
      ],
      [
        'digitoVerificadorInvalido',
        () => http().post('/invoices').send({ accessKey: wrongCheckDigit }),
      ],
      [
        'jsonMalformado',
        () =>
          http()
            .post('/invoices')
            .set('content-type', 'application/json')
            .send('{"accessKey": '),
      ],
    ];

    it('os exemplos de erro do POST são exatamente os que este teste sabe provocar', () => {
      const response = documentedResponses().find(
        (r) => r.method === 'POST' && r.status === '400',
      );
      expect(
        Object.keys(examplesOf(jsonOf(response!.response))).sort(),
      ).toEqual(postCases.map(([name]) => name).sort());
    });

    it.each(postCases)('POST /invoices 400 "%s"', async (name, send) => {
      const res = await send();

      expect(res.status).toBe(400);
      conforms(res, 'POST', '/invoices');
      expect(res.body).toEqual(exampleOf('POST', '/invoices', '400', name));
    });

    it('POST /invoices 413: corpo acima de 10 KB', async () => {
      const res = await http()
        .post('/invoices')
        .send({ accessKey: '1'.repeat(11_000) });

      expect(res.status).toBe(413);
      conforms(res, 'POST', '/invoices');
      expect(res.body).toEqual(exampleOf('POST', '/invoices', '413'));
    });

    it('GET /invoices/{id} 400 e 404', async () => {
      const invalid = await http().get('/invoices/abc');
      expect(invalid.status).toBe(400);
      conforms(invalid, 'GET', '/invoices/{id}');
      expect(invalid.body).toEqual(exampleOf('GET', '/invoices/{id}', '400'));

      const unknown = await http().get(
        '/invoices/00000000-0000-4000-8000-000000000000',
      );
      expect(unknown.status).toBe(404);
      conforms(unknown, 'GET', '/invoices/{id}');
      expect(unknown.body).toEqual(exampleOf('GET', '/invoices/{id}', '404'));
    });

    it('GET /health 200 e 503', async () => {
      const up = await http().get('/health');
      expect(up.status).toBe(200);
      conforms(up, 'GET', '/health');
      expect(up.body).toEqual(exampleOf('GET', '/health', '200'));

      vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(
        new Error('banco fora'),
      );
      const down = await http().get('/health');
      expect(down.status).toBe(503);
      conforms(down, 'GET', '/health');
      expect(down.body).toEqual(exampleOf('GET', '/health', '503'));
    });

    it('500: erro inesperado devolve sempre o corpo genérico documentado', async () => {
      await prisma.$executeRawUnsafe(`
        CREATE FUNCTION zz_falha() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'detalhe interno que não pode vazar'; END $$ LANGUAGE plpgsql`);
      await prisma.$executeRawUnsafe(
        'CREATE TRIGGER zz_falha BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION zz_falha()',
      );
      try {
        const res = await http()
          .post('/invoices')
          .send({ accessKey: generateAccessKey(8) });
        expect(res.status).toBe(500);
        conforms(res, 'POST', '/invoices');
        expect(res.body).toEqual(exampleOf('POST', '/invoices', '500'));

        // O 500 do GET usa a mesma resposta reutilizável (components/responses/InternalError).
        vi.spyOn(prisma.invoice, 'findUnique').mockRejectedValueOnce(
          new Error('falha'),
        );
        const got = await http().get(
          '/invoices/00000000-0000-4000-8000-000000000000',
        );
        expect(got.status).toBe(500);
        conforms(got, 'GET', '/invoices/{id}');
        expect(got.body).toEqual(exampleOf('GET', '/invoices/{id}', '500'));
      } finally {
        await prisma.$executeRawUnsafe('DROP TRIGGER zz_falha ON outbox');
        await prisma.$executeRawUnsafe('DROP FUNCTION zz_falha()');
      }
    });
  });

  describe('cobertura da documentação', () => {
    it('toda resposta documentada (método, caminho, status) foi exercitada contra a API real', () => {
      const documented = documentedResponses()
        .map((r) => `${r.method} ${r.path} ${r.status}`)
        .sort();

      expect([...exercised].sort()).toEqual(documented);
    });

    it('a API não tem nenhuma rota que a documentação não cite (e vice-versa)', () => {
      const instance = app.getHttpAdapter().getInstance() as {
        router?: { stack: Layer[] };
        _router?: { stack: Layer[] };
      };
      const stack = (instance.router ?? instance._router)?.stack ?? [];
      const routes = stack
        .filter((layer) => layer.route)
        .flatMap((layer) =>
          Object.keys(layer.route!.methods).map(
            (method) =>
              `${method.toUpperCase()} ${layer.route!.path.replace(/:(\w+)/g, '{$1}')}`,
          ),
        )
        .sort();
      const documented = Object.entries(spec.paths)
        .flatMap(([path, methods]) =>
          Object.keys(methods).map(
            (method) => `${method.toUpperCase()} ${path}`,
          ),
        )
        .sort();

      expect(routes.length).toBeGreaterThan(0);
      expect(routes).toEqual(documented);
    });

    it('o esquema de erro recusa qualquer campo além de code e message', () => {
      expect(
        schemaNamed('Error')({
          code: 'internal_error',
          message: 'x',
          stack: 'y',
        }),
      ).toBe(false);
    });
  });
});

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}
