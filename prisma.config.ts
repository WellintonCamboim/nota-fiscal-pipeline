import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // `prisma generate` não conecta ao banco, mas lê esta configuração; sem
    // DATABASE_URL (clone novo, antes do .env) usa um endereço de mentira.
    // Qualquer comando que de fato conecte (migrate) falha de forma clara.
    url:
      process.env.DATABASE_URL ??
      'postgresql://unused:unused@localhost:5432/unused',
  },
});
