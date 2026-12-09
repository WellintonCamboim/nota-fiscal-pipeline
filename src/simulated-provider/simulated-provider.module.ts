import { Module } from '@nestjs/common';
import { SimulatedProvider } from './simulated-provider.js';

/** Registrado sempre; só liga o intervalo com SIMULATED_PROVIDER=true. */
@Module({ providers: [SimulatedProvider], exports: [SimulatedProvider] })
export class SimulatedProviderModule {}
