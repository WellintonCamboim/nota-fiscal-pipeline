import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AppConfig } from './config/app-config.js';
import { configureDocs } from './configure-docs.js';
import { HttpErrorFilter } from './interfaces/http/http-error.filter.js';

/**
 * O payload legítimo da API tem cerca de 60 bytes. 10 KB sobram e limitam o que um
 * cliente hostil consegue fazer a API ler e processar (o padrão do Express é 100 KB).
 */
export const MAX_BODY_SIZE = '10kb';

/**
 * Opções de criação da aplicação. `bodyParser: false` desliga o parser de JSON padrão
 * do Nest (limite de 100 KB, mais o de `urlencoded`, que a API não usa): quem registra
 * o parser, com o limite certo, é `configureApp`.
 */
export const CREATE_APP_OPTIONS = { bodyParser: false } as const;

/**
 * Configuração de segurança e de erros da API. Compartilhada pelo `main.ts` e pelos
 * testes e2e, para que o que é testado seja o que sobe em produção.
 */
export function configureApp(app: NestExpressApplication): void {
  // Cabeçalhos de segurança; entre eles, remove o `X-Powered-By: Express`.
  app.use(helmet());
  // Os dados da nota são privados: nenhum cache intermediário deve guardá-los.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useBodyParser('json', { limit: MAX_BODY_SIZE });
  app.useGlobalFilters(new HttpErrorFilter());
  // Documentação interativa: só se DOCS_ENABLED=true. Registrada depois do helmet, que a protege também.
  if (app.get(AppConfig).docsEnabled) configureDocs(app);
}
