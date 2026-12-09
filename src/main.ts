import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { CREATE_APP_OPTIONS, configureApp } from './configure-app.js';

async function bootstrap(): Promise<void> {
  // Logs em JSON, uma linha por evento (legíveis por máquina). LOG_FORMAT=pretty
  // devolve o formato legível para desenvolvimento local.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...CREATE_APP_OPTIONS,
    logger: new ConsoleLogger({ json: process.env.LOG_FORMAT !== 'pretty' }),
  });
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}

await bootstrap();
