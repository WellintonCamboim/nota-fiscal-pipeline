import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  type InvalidAccessKeyCode,
  validateAccessKey,
} from '../domain/access-key.js';
import { type InvoiceResponse, toInvoiceResponse } from './invoice-response.js';
import { InvoicesService } from './invoices.service.js';

const ACCESS_KEY_MESSAGES: Record<InvalidAccessKeyCode, string> = {
  access_key_missing: 'A chave de acesso é obrigatória',
  access_key_invalid_length: 'A chave de acesso deve ter 44 dígitos',
  access_key_not_numeric: 'A chave de acesso deve conter apenas dígitos',
  access_key_invalid_check_digit:
    'O dígito verificador da chave de acesso é inválido',
};

@Controller('invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  /** 201 na criação; 200 com a nota existente no retry (D2). */
  @Post()
  async create(
    @Body() body: { accessKey?: unknown } | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<InvoiceResponse> {
    const validation = validateAccessKey(body?.accessKey);
    if (!validation.valid) {
      throw new BadRequestException({
        code: validation.code,
        message: ACCESS_KEY_MESSAGES[validation.code],
      });
    }

    const { invoice, created } = await this.invoices.create(
      validation.accessKey,
    );
    res.status(created ? 201 : 200);
    return toInvoiceResponse(invoice);
  }

  @Get(':id')
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<InvoiceResponse> {
    return toInvoiceResponse(await this.invoices.findById(id));
  }
}
