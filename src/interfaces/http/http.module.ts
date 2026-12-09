import { Module } from '@nestjs/common';
import { ApplicationModule } from '../../application/application.module.js';
import { InvoicesController } from './invoices.controller.js';

@Module({ imports: [ApplicationModule], controllers: [InvoicesController] })
export class HttpModule {}
