import { AppConfig } from '../../config/app-config.js';
import { PeriodicWorker } from './periodic-worker.js';

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({ workersEnabled: true, workerIntervalMs: 1000, ...overrides }) as AppConfig;

class FakeWorker extends PeriodicWorker {
  protected readonly workerName = 'fake';
  readonly runs = vi.fn().mockResolvedValue(undefined);

  constructor(
    cfg: AppConfig,
    private readonly extraEnabled = true,
  ) {
    super(cfg);
  }

  protected override isEnabled(): boolean {
    return super.isEnabled() && this.extraEnabled;
  }

  protected run(): Promise<unknown> {
    return this.runs();
  }
}

describe('PeriodicWorker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('liga o intervalo na subida da aplicação quando os workers estão habilitados', async () => {
    const worker = new FakeWorker(config());

    worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(3000);

    expect(worker.runs).toHaveBeenCalledTimes(3);
    await worker.onApplicationShutdown();
  });

  it('não liga nada com WORKERS_ENABLED desligado', async () => {
    const worker = new FakeWorker(config({ workersEnabled: false }));

    worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(5000);

    expect(worker.runs).not.toHaveBeenCalled();
  });

  it('um worker pode exigir um segundo interruptor (provedor simulado)', async () => {
    const off = new FakeWorker(config(), false);
    off.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(5000);
    expect(off.runs).not.toHaveBeenCalled();

    const on = new FakeWorker(config(), true);
    on.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(1000);
    expect(on.runs).toHaveBeenCalledTimes(1);
    await on.onApplicationShutdown();
  });

  it('no desligamento, para o intervalo', async () => {
    const worker = new FakeWorker(config());
    worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(1000);

    await worker.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(5000);

    expect(worker.runs).toHaveBeenCalledTimes(1);
  });

  it('desligar sem ter ligado não falha', async () => {
    const worker = new FakeWorker(config({ workersEnabled: false }));
    await expect(worker.onApplicationShutdown()).resolves.toBeUndefined();
  });
});
