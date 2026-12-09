import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { HttpErrorFilter } from './http-error.filter.js';

/** Executa o filtro com uma resposta falsa e devolve o que ele escreveu. */
function run(exception: unknown): {
  status: number;
  body: Record<string, unknown>;
} {
  const written = { status: 0, body: {} as Record<string, unknown> };
  const response = {
    status(code: number) {
      written.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      written.body = body;
    },
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
  new HttpErrorFilter().catch(exception, host);
  return written;
}

describe('HttpErrorFilter', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorLog = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  describe('erros nossos (já trazem `code`)', () => {
    it('passam como estão, só com code e message', () => {
      const result = run(
        new BadRequestException({
          code: 'access_key_invalid_length',
          message: 'A chave de acesso deve ter 44 dígitos',
          extra: 'não deve sair',
        }),
      );

      expect(result).toEqual({
        status: 400,
        body: {
          code: 'access_key_invalid_length',
          message: 'A chave de acesso deve ter 44 dígitos',
        },
      });
    });

    it('preservam o status que a exceção declarou', () => {
      const result = run(
        new NotFoundException({
          code: 'invoice_not_found',
          message: 'Nota não encontrada',
        }),
      );

      expect(result.status).toBe(404);
      expect(result.body.code).toBe('invoice_not_found');
    });
  });

  describe('erros do framework: texto genérico, nunca o original', () => {
    it.each([
      [new NotFoundException('Cannot GET /notas'), 404, 'not_found'],
      [
        new BadRequestException('Unexpected token n in JSON at position 0'),
        400,
        'bad_request',
      ],
      [
        new BadRequestException(['accessKey must be a string']),
        400,
        'bad_request',
      ],
      [new HttpException('Payload Too Large', 413), 413, 'payload_too_large'],
      [new HttpException('Unsupported', 415), 415, 'unsupported_media_type'],
      [new HttpException('Too many', 429), 429, 'too_many_requests'],
    ])('%s → %i %s', (exception, status, code) => {
      const result = run(exception);

      expect(result.status).toBe(status);
      expect(result.body.code).toBe(code);
      expect(Object.keys(result.body).sort()).toEqual(['code', 'message']);
      expect(JSON.stringify(result.body)).not.toMatch(
        /Cannot GET|Unexpected token|accessKey must|Payload Too Large/,
      );
    });

    it('um erro de parser que não é HttpException (status 413) também é traduzido', () => {
      const result = run(
        Object.assign(new Error('request entity too large'), {
          status: 413,
          type: 'entity.too.large',
        }),
      );

      expect(result).toMatchObject({
        status: 413,
        body: { code: 'payload_too_large' },
      });
    });

    it('um 4xx desconhecido vira erro genérico de requisição, com o status preservado', () => {
      const result = run(new HttpException('Sou um bule', 418));

      expect(result.status).toBe(418);
      expect(result.body.code).toBe('bad_request');
    });

    it('erros 4xx não são logados como erro (ruído de cliente)', () => {
      run(new NotFoundException());
      run(new BadRequestException('x'));

      expect(errorLog).not.toHaveBeenCalled();
    });
  });

  describe('erros inesperados: nada vaza para o cliente', () => {
    it.each([
      [
        'Error com segredo na mensagem',
        new Error('connect ECONNREFUSED db:5432 password=s3cr3t'),
      ],
      [
        'erro do Prisma',
        Object.assign(
          new Error('Invalid `prisma.invoice.findUnique()` invocation'),
          { name: 'PrismaClientKnownRequestError' },
        ),
      ],
      [
        'InternalServerErrorException com detalhe',
        new InternalServerErrorException('detalhe interno da tabela invoices'),
      ],
      ['string solta', 'algo deu errado: token=abc'],
      ['null', null],
      ['undefined', undefined],
      ['objeto qualquer', { password: 'x' }],
    ])('%s → 500 internal_error, sem nenhum detalhe', (_name, exception) => {
      const result = run(exception);

      expect(result).toEqual({
        status: 500,
        body: { code: 'internal_error', message: 'Erro interno do servidor' },
      });
      expect(JSON.stringify(result.body)).not.toMatch(
        /s3cr3t|ECONNREFUSED|Prisma|invoices|token|password/,
      );
    });

    it('o detalhe e a stack vão para o log, com evento nomeado', () => {
      run(new Error('falha no banco: host db:5432'));

      expect(errorLog).toHaveBeenCalledTimes(1);
      const logged = errorLog.mock.calls[0][0] as Record<string, unknown>;
      expect(logged).toMatchObject({ event: 'http.unhandled_error' });
      expect(logged.error).toContain('falha no banco');
      expect(String(logged.stack)).toContain('Error');
    });

    it('um HttpException 5xx também é logado e genérico', () => {
      const result = run(new HttpException('detalhe interno', 503));

      expect(result.body.code).toBe('service_unavailable');
      expect(JSON.stringify(result.body)).not.toContain('detalhe interno');
      expect(errorLog).toHaveBeenCalledTimes(1);
    });
  });
});
