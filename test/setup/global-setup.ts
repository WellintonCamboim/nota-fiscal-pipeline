import { execSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';

let container: StartedPostgreSqlContainer;

/**
 * Sobe um PostgreSQL descartável e aplica as migrations reais no banco-modelo
 * (`test`). Cada arquivo de teste clona esse modelo (test/helpers/test-database.ts),
 * então os arquivos não compartilham dados e podem rodar em paralelo.
 */
export async function setup(): Promise<void> {
  container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const templateUrl = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: templateUrl },
    stdio: 'pipe',
  });
  // Conexão administrativa: CREATE DATABASE não pode partir do próprio modelo.
  process.env.E2E_ADMIN_URL = templateUrl.replace(/\/test$/, '/postgres');
  process.env.E2E_TEMPLATE_DB = 'test';
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
