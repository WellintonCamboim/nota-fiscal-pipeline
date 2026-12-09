import { randomUUID } from 'node:crypto';
import pg from 'pg';

export interface IsolatedDatabase {
  url: string;
  drop(): Promise<void>;
}

/** Clona o banco-modelo (já migrado) para um banco só deste arquivo de teste. */
export async function createIsolatedDatabase(): Promise<IsolatedDatabase> {
  const adminUrl = process.env.E2E_ADMIN_URL;
  const template = process.env.E2E_TEMPLATE_DB;
  if (!adminUrl || !template) {
    throw new Error('globalSetup dos testes e2e não foi executado');
  }
  const name = `t_${randomUUID().replaceAll('-', '')}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  } finally {
    await admin.end();
  }

  return {
    url: adminUrl.replace(/\/postgres$/, `/${name}`),
    async drop() {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
}
