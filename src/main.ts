import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  // Logs em JSON, uma linha por evento (legíveis por máquina). LOG_FORMAT=pretty
  // devolve o formato legível para desenvolvimento local.
  const app = await NestFactory.create(AppModule, {
    logger: new ConsoleLogger({ json: process.env.LOG_FORMAT !== 'pretty' }),
  });
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}

await bootstrap();
