import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/test-app.js';

describe('HTTP: saúde e entradas inválidas', () => {
  let app: INestApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health responde 200 com o banco ativo', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', database: 'up' });
  });

  it('JSON malformado no POST /invoices responde 400', async () => {
    await request(app.getHttpServer())
      .post('/invoices')
      .set('content-type', 'application/json')
      .send('{"accessKey": ')
      .expect(400);
  });

  it('corpo JSON que não é objeto (texto solto) responde 400, recusado pelo próprio parser', async () => {
    await request(app.getHttpServer())
      .post('/invoices')
      .set('content-type', 'application/json')
      .send('"texto solto"')
      .expect(400);
  });

  it('corpo JSON vazio ({}) responde 400 com o código da chave', async () => {
    const res = await request(app.getHttpServer())
      .post('/invoices')
      .send({})
      .expect(400);
    expect(res.body.code).toBe('access_key_missing');
  });

  it('rota inexistente responde 404', async () => {
    await request(app.getHttpServer()).get('/notas').expect(404);
  });
});
