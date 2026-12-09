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
    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
