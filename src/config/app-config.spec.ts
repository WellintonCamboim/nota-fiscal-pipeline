import { AppConfig } from './app-config.js';

const KEYS = [
  'WORKERS_ENABLED',
  'SIMULATED_PROVIDER',
  'DOCS_ENABLED',
  'WORKER_INTERVAL_MS',
  'QUEUE_VISIBILITY_TIMEOUT_MS',
  'QUEUE_MAX_ATTEMPTS',
  'BACKOFF_BASE_MS',
  'BACKOFF_MAX_MS',
] as const;

describe('AppConfig', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('tem padrões seguros: workers ligados, provedor simulado desligado', () => {
    const config = new AppConfig();

    expect(config).toMatchObject({
      workersEnabled: true,
      simulatedProviderEnabled: false,
      docsEnabled: false,
      workerIntervalMs: 1000,
      queueVisibilityTimeoutMs: 30_000,
      queueMaxAttempts: 5,
      backoffBaseMs: 1000,
      backoffMaxMs: 60_000,
    });
  });

  it('o provedor simulado só liga com o texto exato "true"', () => {
    for (const value of ['1', 'TRUE', 'yes', '']) {
      process.env.SIMULATED_PROVIDER = value;
      expect(new AppConfig().simulatedProviderEnabled).toBe(false);
    }
    process.env.SIMULATED_PROVIDER = 'true';
    expect(new AppConfig().simulatedProviderEnabled).toBe(true);
  });

  it('a documentação interativa só liga com o texto exato "true"', () => {
    for (const value of ['1', 'TRUE', 'yes', '']) {
      process.env.DOCS_ENABLED = value;
      expect(new AppConfig().docsEnabled).toBe(false);
    }
    process.env.DOCS_ENABLED = 'true';
    expect(new AppConfig().docsEnabled).toBe(true);
  });

  it('os workers só desligam com o texto exato "false"', () => {
    process.env.WORKERS_ENABLED = 'false';
    expect(new AppConfig().workersEnabled).toBe(false);
    process.env.WORKERS_ENABLED = '0';
    expect(new AppConfig().workersEnabled).toBe(true);
  });

  it('lê números do ambiente', () => {
    process.env.QUEUE_MAX_ATTEMPTS = '9';
    process.env.WORKER_INTERVAL_MS = '250';

    expect(new AppConfig()).toMatchObject({
      queueMaxAttempts: 9,
      workerIntervalMs: 250,
    });
  });

  it.each(['abc', '0', '-5', ''])(
    'valor numérico inválido (%j) cai no padrão',
    (value) => {
      process.env.QUEUE_MAX_ATTEMPTS = value;
      expect(new AppConfig().queueMaxAttempts).toBe(5);
    },
  );
});
