import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Um PostgreSQL real é iniciado uma vez (Testcontainers) para toda a suíte.
    globalSetup: ['./test/setup/global-setup.ts'],
    // Os arquivos compartilham o mesmo banco: rodam um por vez.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // Workers desligados: os testes chamam processBatch() e controlam o tempo.
    env: { WORKERS_ENABLED: 'false' },
  },
});
