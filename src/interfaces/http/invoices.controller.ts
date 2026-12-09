import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CreateInvoice } from '../../application/use-cases/create-invoice.js';
import { GetInvoice } from '../../application/use-cases/get-invoice.js';
import type { InvalidAccessKeyCode } from '../../domain/access-key.js';
import { type InvoiceResponse, toInvoiceResponse } from './invoice-response.js';

const ACCESS_KEY_MESSAGES: Record<InvalidAccessKeyCode, string> = {
  access_key_missing: 'A chave de acesso é obrigatória',
  access_key_invalid_length: 'A chave de acesso deve ter 44 dígitos',
  access_key_not_numeric: 'A chave de acesso deve conter apenas dígitos',
  access_key_invalid_check_digit:
    'O dígito verificador da chave de acesso é inválido',
};

/** Adapter HTTP: traduz o resultado dos casos de uso em status e corpo. */
@Controller('invoices')
export class InvoicesController {
  constructor(
    private readonly createInvoice: CreateInvoice,
    private readonly getInvoice: GetInvoice,
  ) {}

  /** 201 na criação; 200 com a nota existente no retry (D2). */
  @Post()
  async create(
    @Body() body: { accessKey?: unknown } | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<InvoiceResponse> {
    const result = await this.createInvoice.execute(body?.accessKey);
    if (result.kind === 'invalid') {
      throw new BadRequestException({
        code: result.code,
        message: ACCESS_KEY_MESSAGES[result.code],
      });
    }
    res.status(result.kind === 'created' ? 201 : 200);
    return toInvoiceResponse(result.invoice);
  }

  @Get(':id')
  async findOne(
    @Param(
      'id',
      new ParseUUIDPipe({
        exceptionFactory: () =>
          new BadRequestException({
            code: 'invalid_invoice_id',
            message: 'O identificador da nota deve ser um UUID',
          }),
      }),
    )
    id: string,
  ): Promise<InvoiceResponse> {
    const invoice = await this.getInvoice.execute(id);
    if (!invoice) {
      throw new NotFoundException({
        code: 'invoice_not_found',
        message: 'Nota não encontrada',
      });
    }
    return toInvoiceResponse(invoice);
  }
}
