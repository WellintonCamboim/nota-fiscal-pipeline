import { Global, Injectable, Module } from '@nestjs/common';

const int = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** Configuração lida do ambiente, com padrões seguros para desenvolvimento. */
@Injectable()
export class AppConfig {
  /** Liga os workers periódicos. Os testes desligam e chamam processBatch() à mão. */
  readonly workersEnabled = process.env.WORKERS_ENABLED !== 'false';
  /**
   * Liga o provedor simulado (um processo que faria o papel do provedor externo).
   * Desligado por padrão: em produção quem responde é o provedor de verdade.
   */
  readonly simulatedProviderEnabled = process.env.SIMULATED_PROVIDER === 'true';
  /**
   * Serve a documentação interativa da API (Swagger UI) em `/docs`. Desligado por padrão:
   * a especificação em `docs/openapi.yaml` continua disponível no repositório de qualquer forma.
   */
  readonly docsEnabled = process.env.DOCS_ENABLED === 'true';
  readonly workerIntervalMs = int('WORKER_INTERVAL_MS', 1000);
  /** Tempo que uma mensagem fica travada para quem a pegou, antes de ser reentregue. */
  readonly queueVisibilityTimeoutMs = int(
    'QUEUE_VISIBILITY_TIMEOUT_MS',
    30_000,
  );
  /** Entregas por mensagem antes de ir para a fila morta (DEAD). */
  readonly queueMaxAttempts = int('QUEUE_MAX_ATTEMPTS', 5);
  readonly backoffBaseMs = int('BACKOFF_BASE_MS', 1000);
  readonly backoffMaxMs = int('BACKOFF_MAX_MS', 60_000);
}

@Global()
@Module({ providers: [AppConfig], exports: [AppConfig] })
export class ConfigModule {}
