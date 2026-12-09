import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Validator } from '@seriousme/openapi-schema-validator';
import {
  documentedResponses,
  examplesOf,
  jsonOf,
  operationOf,
  schemaNamed,
  spec,
  validatorFor,
} from '../test/helpers/openapi.js';

/**
 * A documentação da API (docs/openapi.yaml) é a fonte única, escrita à mão. Estes testes garantem,
 * sem subir nada, que ela é uma especificação válida e que ela é coerente por dentro: os exemplos
 * obedecem aos esquemas e os códigos de erro existem no código. Que as respostas REAIS obedecem a
 * ela é o trabalho de test/openapi-contract.e2e-spec.ts.
 */
const ROOT = resolve(import.meta.dirname, '..');

const sourceText = (dir: string): string =>
  readdirSync(dir)
    .map((name) => {
      const path = resolve(dir, name);
      if (statSync(path).isDirectory())
        return name === 'generated' ? '' : sourceText(path);
      return name.endsWith('.ts') && !name.endsWith('.spec.ts')
        ? readFileSync(path, 'utf8')
        : '';
    })
    .join('\n');

describe('docs/openapi.yaml', () => {
  it('é uma especificação OpenAPI 3.0 válida', async () => {
    const validator = new Validator();
    const result = await validator.validate(
      spec as unknown as Record<string, unknown>,
    );

    expect(validator.version).toBe('3.0');
    expect(result.valid, JSON.stringify(result.errors)).toBe(true);
  });

  it('documenta exatamente os endpoints que a API tem', () => {
    const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
    );

    expect(operations.sort()).toEqual([
      'GET /health',
      'GET /invoices/{id}',
      'POST /invoices',
    ]);
  });

  it('toda operação tem operationId único, tag, resumo e descrição', () => {
    const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => ({
        path,
        method,
        op: operationOf(method, path),
      })),
    );
    const ids = operations.map((o) => o.op.operationId);

    expect(new Set(ids).size).toBe(ids.length);
    for (const { path, method, op } of operations) {
      expect(op.tags?.length, `${method} ${path}: tags`).toBeGreaterThan(0);
      expect(op.summary, `${method} ${path}: summary`).toBeTruthy();
      expect(op.description, `${method} ${path}: description`).toBeTruthy();
    }
  });

  describe('exemplos', () => {
    it('todo exemplo de resposta obedece ao esquema da resposta', () => {
      const checked: string[] = [];
      for (const { method, path, status, response } of documentedResponses()) {
        const media = jsonOf(response);
        if (!media?.schema) continue;
        const validate = validatorFor(media.schema);
        for (const [name, value] of Object.entries(examplesOf(media))) {
          expect(
            validate(value),
            `${method} ${path} ${status} "${name}": ${JSON.stringify(validate.errors)}`,
          ).toBe(true);
          checked.push(`${method} ${path} ${status} ${name}`);
        }
      }
      expect(checked.length).toBeGreaterThanOrEqual(15);
    });

    it('todo exemplo de requisição obedece ao esquema da requisição', () => {
      const media = operationOf('POST', '/invoices').requestBody?.content[
        'application/json'
      ];
      const validate = validatorFor(media?.schema ?? {});
      const examples = examplesOf(media);

      expect(Object.keys(examples).sort()).toEqual([
        'aprovada',
        'cancelada',
        'duplicada',
        'incompleta',
        'silenciosa',
      ]);
      for (const [name, value] of Object.entries(examples)) {
        expect(
          validate(value),
          `exemplo "${name}": ${JSON.stringify(validate.errors)}`,
        ).toBe(true);
      }
    });

    it('as chaves dos exemplos têm dígito verificador válido e cobrem os cinco cenários', async () => {
      const { validateAccessKey } = await import('./domain/access-key.js');
      const { scenarioFor } = await import('./simulated-provider/scenarios.js');
      const examples = examplesOf(
        operationOf('POST', '/invoices').requestBody?.content[
          'application/json'
        ],
      );

      const scenarios = Object.entries(examples).map(([name, body]) => {
        const { accessKey } = body as { accessKey: string };
        expect(validateAccessKey(accessKey), name).toMatchObject({
          valid: true,
        });
        return scenarioFor(accessKey);
      });
      expect(new Set(scenarios)).toEqual(
        new Set([
          'approved',
          'approved_twice',
          'cancelled',
          'incomplete',
          'silent',
        ]),
      );
    });

    it('todo exemplo de nota é coerente com a máquina de estados (as mesmas regras do banco)', () => {
      const invoices: [string, Record<string, unknown>][] = [];
      for (const { method, path, status, response } of documentedResponses()) {
        const media = jsonOf(response);
        if (media?.schema?.$ref !== '#/components/schemas/Invoice') continue;
        for (const [name, value] of Object.entries(examplesOf(media))) {
          invoices.push([
            `${method} ${path} ${status} ${name}`,
            value as Record<string, unknown>,
          ]);
        }
      }

      expect(invoices.length).toBeGreaterThanOrEqual(6);
      for (const [where, invoice] of invoices) {
        if (invoice.status === 'ANALISE') {
          expect(invoice, where).toMatchObject({
            approvedAt: null,
            rejectedAt: null,
            rejectionReason: null,
            cnpj: null,
            amount: null,
          });
        } else if (invoice.status === 'APROVADA') {
          expect(invoice.approvedAt, where).not.toBeNull();
          expect(invoice.cnpj, where).not.toBeNull();
          expect(invoice.amount, where).not.toBeNull();
          expect(invoice.issueDate, where).not.toBeNull();
          expect(invoice, where).toMatchObject({
            cancelled: false,
            rejectedAt: null,
            rejectionReason: null,
          });
        } else {
          expect(invoice.rejectedAt, where).not.toBeNull();
          expect(invoice.rejectionReason, where).toBeTruthy();
          expect(invoice, where).toMatchObject({ approvedAt: null });
        }
      }
    });
  });

  describe('contrato de erros', () => {
    const source = sourceText(resolve(ROOT, 'src'));
    const enumerated = (): string[] =>
      (spec.components.schemas.Error.properties as { code: { enum: string[] } })
        .code.enum;

    it('todo `code` do esquema de erro existe no código', () => {
      for (const code of enumerated()) {
        expect(source, `code "${code}" não existe no código`).toContain(
          `'${code}'`,
        );
      }
    });

    it('todo exemplo de erro usa um code do esquema', () => {
      const codes = new Set(enumerated());
      let seen = 0;
      for (const { method, path, status, response } of documentedResponses()) {
        for (const [name, value] of Object.entries(
          examplesOf(jsonOf(response)),
        )) {
          const body = value as { code?: string };
          if (!body || typeof body.code !== 'string') continue;
          expect(
            codes.has(body.code),
            `${method} ${path} ${status} "${name}": ${body.code}`,
          ).toBe(true);
          seen++;
        }
      }
      expect(seen).toBeGreaterThanOrEqual(10);
    });

    it('o esquema de erro só admite code e message (nada vaza num campo extra)', () => {
      expect(
        schemaNamed('Error')({
          code: 'internal_error',
          message: 'x',
          stack: 'vazou',
        }),
      ).toBe(false);
    });
  });

  it('o esquema da nota exige exatamente os campos que a API devolve', () => {
    const required = (spec.components.schemas.Invoice.required as string[])
      .slice()
      .sort();

    expect(required).toEqual(
      [
        'accessKey',
        'amount',
        'approvedAt',
        'cancelled',
        'cnpj',
        'createdAt',
        'id',
        'issueDate',
        'rejectedAt',
        'rejectionReason',
        'status',
        'updatedAt',
      ].sort(),
    );
    expect(
      Object.keys(spec.components.schemas.Invoice.properties as object).sort(),
    ).toEqual(required);
  });
});
