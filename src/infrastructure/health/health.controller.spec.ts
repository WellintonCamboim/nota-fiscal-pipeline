import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import type { PrismaService } from '../persistence/prisma.service.js';

function controllerWith(queryRaw: () => Promise<unknown>): HealthController {
  return new HealthController({
    $queryRaw: queryRaw,
  } as unknown as PrismaService);
}

describe('HealthController', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  it('responde ok quando o banco responde', async () => {
    const controller = controllerWith(async () => [{ '?column?': 1 }]);
    await expect(controller.check()).resolves.toEqual({
      status: 'ok',
      database: 'up',
    });
  });

  it('responde 503 quando o banco falha', async () => {
    const controller = controllerWith(async () => {
      throw new Error('connection refused');
    });
    const error = await controller.check().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      code: 'database_unavailable',
      message: 'O banco de dados está indisponível',
    });
  });
});
