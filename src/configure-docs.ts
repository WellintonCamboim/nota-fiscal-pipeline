import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { parse } from 'yaml';

/**
 * A especificação OpenAPI é a fonte única da documentação da API (contract-first): fica em
 * `docs/openapi.yaml`, um nível acima de `src/` (e de `dist/`, no build), e um teste confere
 * que as respostas reais obedecem a ela.
 */
export const OPENAPI_PATH = resolve(
  import.meta.dirname,
  '../docs/openapi.yaml',
);

export function loadOpenApiDocument(): OpenAPIObject {
  return parse(readFileSync(OPENAPI_PATH, 'utf8')) as OpenAPIObject;
}

/** Serve a UI interativa (Swagger UI) em `/docs`, e a especificação em `/docs/openapi.json|yaml`. */
export function configureDocs(app: NestExpressApplication): void {
  SwaggerModule.setup('docs', app, loadOpenApiDocument(), {
    customSiteTitle: 'nota-fiscal-pipeline: API',
    jsonDocumentUrl: 'docs/openapi.json',
    yamlDocumentUrl: 'docs/openapi.yaml',
    swaggerOptions: {
      displayRequestDuration: true,
      docExpansion: 'list',
      tryItOutEnabled: true,
    },
  });
}
