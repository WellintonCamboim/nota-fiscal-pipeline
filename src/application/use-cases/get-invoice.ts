import { Injectable } from '@nestjs/common';
import type { Invoice } from '../../domain/invoice.js';
import { InvoiceRepository } from '../ports/invoice.repository.js';

@Injectable()
export class GetInvoice {
  constructor(private readonly invoices: InvoiceRepository) {}

  /** Devolve null se não existe. */
  execute(id: string): Promise<Invoice | null> {
    return this.invoices.findById(id);
  }
}
