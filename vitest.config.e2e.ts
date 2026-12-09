import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**', 'src/**/*.spec.ts', 'src/main.ts'],
      reportsDirectory: 'coverage-e2e',
    },
    include: ['**/*.e2e-spec.ts'],
    // Um PostgreSQL real é iniciado uma vez (Testcontainers); cada arquivo clona o seu banco.
    globalSetup: ['./test/setup/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // Workers desligados: os testes chamam processBatch() e controlam o tempo.
    env: { WORKERS_ENABLED: 'false' },
  },
});
