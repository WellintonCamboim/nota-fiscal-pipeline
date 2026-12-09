import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { loadOpenApiDocument } from '../src/configure-docs.js';
import { createTestApp } from './helpers/test-app.js';

/** A configuração é lida quando a aplicação nasce: o valor certo precisa estar no ambiente antes. */
async function appWithDocs(enabled: boolean): Promise<INestApplication> {
  if (enabled) process.env.DOCS_ENABLED = 'true';
  else delete process.env.DOCS_ENABLED;
  return (await createTestApp()).app;
}

describe('Documentação interativa (/docs)', () => {
  describe('ligada (DOCS_ENABLED=true)', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await appWithDocs(true);
    });
    afterAll(async () => {
      await app.close();
    });

    const get = (path: string) => request(app.getHttpServer()).get(path);

    it('serve a Swagger UI', async () => {
      const res = await get('/docs').expect(200);

      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('swagger-ui');
    });

    it('serve a especificação, em JSON e em YAML, idêntica à do repositório', async () => {
      const json = await get('/docs/openapi.json').expect(200);
      const yaml = await get('/docs/openapi.yaml').expect(200);

      expect(json.headers['content-type']).toContain('application/json');
      expect(json.body).toEqual(
        JSON.parse(JSON.stringify(loadOpenApiDocument())),
      );
      expect(yaml.headers['content-type']).toContain('yaml');
      expect(yaml.text).toContain('openapi: 3.0.3');
      expect(json.body.paths).toHaveProperty(['/invoices']);
    });

    it('o "Try it out" chama o mesmo servidor que serve a página (servidor relativo)', async () => {
      const spec = (await get('/docs/openapi.json').expect(200)).body;

      expect(spec.servers).toEqual([expect.objectContaining({ url: '/' })]);
    });

    it('todo recurso que a página carrega existe e vem do mesmo servidor', async () => {
      const html = (await get('/docs').expect(200)).text;
      const resources = [
        ...html.matchAll(/<(?:script|link)[^>]*(?:src|href)="([^"]+)"/g),
      ].map((m) => m[1]);

      expect(resources.length).toBeGreaterThanOrEqual(4);
      for (const resource of resources) {
        expect(
          resource,
          'recurso externo (CDN) não é permitido pela CSP nem pela privacidade',
        ).toMatch(/^\.\/docs\//);
        await get(resource.replace('./docs/', '/docs/')).expect(200);
      }
    });

    it('a política de segurança (helmet) não quebra a página: nenhum script inline, e estilo inline só se permitido', async () => {
      const res = await get('/docs').expect(200);
      const csp = String(res.headers['content-security-policy']);
      const inlineScripts = [
        ...res.text.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g),
      ];
      const inlineStyles = [...res.text.matchAll(/<style[^>]*>|\sstyle="/g)];

      // Sem script inline, `script-src 'self'` basta (e o helmet continua estrito).
      expect(inlineScripts).toHaveLength(0);
      expect(csp).toMatch(/script-src 'self'(;|$)/);
      expect(csp).not.toContain("'unsafe-eval'");
      // A UI usa estilo inline: o helmet precisa liberá-lo para estilos (e só para estilos).
      if (inlineStyles.length > 0)
        expect(csp).toMatch(/style-src [^;]*'unsafe-inline'/);
      expect(csp).not.toMatch(/script-src [^;]*'unsafe-inline'/);
    });

    it('as páginas da documentação também levam os cabeçalhos de segurança e não são cacheadas', async () => {
      const res = await get('/docs').expect(200);

      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('um caminho inexistente debaixo de /docs continua no contrato único de erro', async () => {
      const res = await get('/docs/nao-existe').expect(404);

      expect(res.body).toEqual({
        code: 'not_found',
        message: 'Recurso não encontrado',
      });
    });
  });

  describe('desligada (padrão)', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await appWithDocs(false);
    });
    afterAll(async () => {
      await app.close();
    });

    it.each(['/docs', '/docs/openapi.json', '/docs/openapi.yaml'])(
      'GET %s -> 404 no contrato de erro',
      async (path) => {
        const res = await request(app.getHttpServer()).get(path).expect(404);

        expect(res.body.code).toBe('not_found');
      },
    );

    it('a API em si continua igual', async () => {
      await request(app.getHttpServer()).get('/health').expect(200);
    });
  });
});
