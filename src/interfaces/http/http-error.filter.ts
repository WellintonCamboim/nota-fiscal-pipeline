import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { describeError } from '../../application/describe-error.js';
import { redactSensitive } from '../../application/redact.js';
import { LogEvents } from '../../application/log-events.js';

/** Corpo de todo erro da API: um código estável (inglês) e um texto para humanos (português). */
export interface ErrorBody {
  code: string;
  message: string;
}

const GENERIC: Record<number, ErrorBody> = {
  400: { code: 'bad_request', message: 'Requisição inválida' },
  401: { code: 'unauthorized', message: 'Autenticação necessária' },
  403: { code: 'forbidden', message: 'Acesso negado' },
  404: { code: 'not_found', message: 'Recurso não encontrado' },
  405: { code: 'method_not_allowed', message: 'Método não permitido' },
  413: {
    code: 'payload_too_large',
    message: 'O corpo da requisição é grande demais',
  },
  415: {
    code: 'unsupported_media_type',
    message: 'Tipo de conteúdo não suportado',
  },
  429: { code: 'too_many_requests', message: 'Requisições demais' },
  500: { code: 'internal_error', message: 'Erro interno do servidor' },
  503: { code: 'service_unavailable', message: 'Serviço indisponível' },
};

const isCoded = (value: unknown): value is ErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ErrorBody).code === 'string' &&
  typeof (value as ErrorBody).message === 'string';

/** Status HTTP de um erro: o da HttpException, o de um erro de parser (4xx) ou 500. */
function statusOf(exception: unknown): number {
  if (exception instanceof HttpException) return exception.getStatus();
  const raw =
    (exception as { status?: unknown; statusCode?: unknown } | null) ?? {};
  const status = raw.status ?? raw.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500
    ? status
    : 500;
}

/**
 * Filtro global: **todo** erro sai como `{ code, message }`.
 *  - Erros nossos (já com `code`) passam como estão.
 *  - Erros do framework (rota inexistente, JSON malformado, corpo grande…) viram um
 *    texto genérico: o texto original do parser não é repassado ao cliente.
 *  - Qualquer outra coisa (erro de banco, bug) vira `500 internal_error`, sem detalhe
 *    algum no corpo; o detalhe e a stack vão **só** para o log.
 */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost): void {
    const status = statusOf(exception);
    const response =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const body: ErrorBody = isCoded(response)
      ? { code: response.code, message: response.message }
      : (GENERIC[status] ?? (status >= 500 ? GENERIC[500] : GENERIC[400]));

    if (status >= 500) {
      this.logger.error({
        event: LogEvents.HTTP_UNHANDLED_ERROR,
        error: describeError(exception),
        // A stack pode repetir a mensagem do erro: também passa pela redação.
        stack:
          exception instanceof Error && exception.stack
            ? redactSensitive(exception.stack)
            : undefined,
      });
    }
    host.switchToHttp().getResponse<Response>().status(status).json(body);
  }
}
