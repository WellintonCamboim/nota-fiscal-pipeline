import { Logger } from '@nestjs/common';
import { PeriodicTask } from './periodic-task.js';

const INTERVAL = 1000;

describe('PeriodicTask', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    errorLog = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('só começa a rodar depois do primeiro intervalo e repete a cada intervalo', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const task = new PeriodicTask('t', INTERVAL, run);

    task.start();
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(run).toHaveBeenCalledTimes(3);

    await task.stop();
  });

  it('chamar start() de novo não cria um segundo intervalo', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const task = new PeriodicTask('t', INTERVAL, run);

    task.start();
    task.start();
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(run).toHaveBeenCalledTimes(1);
    await task.stop();
  });

  it('não sobrepõe rodadas: enquanto uma não termina, as próximas são puladas', async () => {
    let finish!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const task = new PeriodicTask('t', INTERVAL, run);

    task.start();
    await vi.advanceTimersByTimeAsync(INTERVAL * 4); // 4 ticks, a 1ª rodada segue aberta
    expect(run).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(run).toHaveBeenCalledTimes(2); // liberou: o próximo tick roda

    finish();
    await task.stop();
  });

  it('um erro na rodada é logado e as rodadas seguintes continuam', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('banco fora do ar'))
      .mockResolvedValue(undefined);
    const task = new PeriodicTask('relay', INTERVAL, run);

    task.start();
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(run).toHaveBeenCalledTimes(3);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0][0]).toMatchObject({ event: 'relay.failed' });
    await task.stop();
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['um número', 42],
  ])(
    'rejeição com %s (sem Error) é logada e o laço continua',
    async (_name, reason) => {
      const run = vi
        .fn()
        .mockRejectedValueOnce(reason)
        .mockResolvedValue(undefined);
      const task = new PeriodicTask('t', INTERVAL, run);

      task.start();
      await vi.advanceTimersByTimeAsync(INTERVAL * 3);

      expect(run).toHaveBeenCalledTimes(3);
      expect(errorLog).toHaveBeenCalledTimes(1);
      await task.stop();
    },
  );

  it('o erro que o laço registra não carrega chave de acesso nem CNPJ', async () => {
    const key = '35241112345678000195550010000001011000000017';
    const run = vi.fn().mockRejectedValue(new Error(`falha na nota ${key}`));
    const task = new PeriodicTask('relay', INTERVAL, run);

    task.start();
    await vi.advanceTimersByTimeAsync(INTERVAL);

    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain('relay.failed');
    expect(logged).not.toContain(key);
    expect(logged).not.toContain('12345678000195');
    await task.stop();
  });

  it('uma exceção síncrona em run() também não derruba o processo', async () => {
    const run = vi
      .fn<() => Promise<unknown>>()
      .mockImplementationOnce(() => {
        throw new Error('falha síncrona');
      })
      .mockResolvedValue(undefined);
    const task = new PeriodicTask('t', INTERVAL, run);

    task.start();
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(run).toHaveBeenCalledTimes(3);
    expect(errorLog).toHaveBeenCalledTimes(1);
    await task.stop();
  });

  it('stop() para os ticks e espera a rodada em andamento terminar', async () => {
    let finish!: () => void;
    let finished = false;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            finished = true;
            resolve();
          };
        }),
    );
    const task = new PeriodicTask('t', INTERVAL, run);
    task.start();
    await vi.advanceTimersByTimeAsync(INTERVAL);

    let stopped = false;
    const stopping = task.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(stopped).toBe(false); // ainda esperando a rodada

    finish();
    await stopping;
    expect(finished).toBe(true);
    expect(stopped).toBe(true);

    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    expect(run).toHaveBeenCalledTimes(1); // nenhum tick depois do stop
  });

  it('stop() sem start() não faz nada', async () => {
    const task = new PeriodicTask('t', INTERVAL, vi.fn());
    await expect(task.stop()).resolves.toBeUndefined();
  });
});
