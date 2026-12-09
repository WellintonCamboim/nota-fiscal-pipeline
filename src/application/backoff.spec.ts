import { backoffMs } from './backoff.js';

describe('backoffMs', () => {
  it('dobra a espera a cada tentativa', () => {
    expect([1, 2, 3, 4].map((n) => backoffMs(n, 1000, 60_000))).toEqual([
      1000, 2000, 4000, 8000,
    ]);
  });

  it('respeita o teto', () => {
    expect(backoffMs(10, 1000, 60_000)).toBe(60_000);
    expect(backoffMs(100, 1000, 60_000)).toBe(60_000);
  });

  it('trata tentativa 0 como a primeira', () => {
    expect(backoffMs(0, 500, 10_000)).toBe(500);
  });
});
