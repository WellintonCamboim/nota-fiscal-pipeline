import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describeError } from '../../application/describe-error.js';
import { PrismaService } from '../persistence/prisma.service.js';
import { LogEvents } from '../../application/log-events.js';

@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check(): Promise<{ status: 'ok'; database: 'up' }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', database: 'up' };
    } catch (error) {
      this.logger.error({
        event: LogEvents.HEALTH_DATABASE_UNREACHABLE,
        error: describeError(error),
      });
      // Mesmo contrato de erro do resto da API, com um código específico (útil a quem monitora).
      throw new ServiceUnavailableException({
        code: 'database_unavailable',
        message: 'O banco de dados está indisponível',
      });
    }
  }
}
