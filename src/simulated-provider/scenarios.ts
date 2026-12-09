import type { EnrichmentCompleted } from '../application/messages/contracts.js';

/**
 * Cenários do provedor simulado, escolhidos pelo último dígito do código
 * numérico da chave (posição 43, o dígito logo antes do DV). Assim quem testa
 * pelo `docker compose` consegue provocar cada caso só escolhendo a chave.
 *
 *   6 → aprovada, mas a resposta é entregue DUAS vezes (mostra a idempotência)
 *   7 → nota cancelada
 *   8 → resultado incompleto (sem CNPJ)
 *   9 → o provedor não responde (a nota fica em análise)
 *   demais → aprovada
 */
export type Scenario =
  'approved' | 'approved_twice' | 'cancelled' | 'incomplete' | 'silent';

const SCENARIO_DIGIT = 42;

export function scenarioFor(accessKey: string): Scenario {
  switch (accessKey[SCENARIO_DIGIT]) {
    case '6':
      return 'approved_twice';
    case '7':
      return 'cancelled';
    case '8':
      return 'incomplete';
    case '9':
      return 'silent';
    default:
      return 'approved';
  }
}

/**
 * Dados que o provedor "consultou", derivados da própria chave, como numa chave
 * real: o CNPJ do emitente está nas posições 7 a 20, o ano e o mês nas 3 a 6.
 * O valor sai do número da nota. Sem aleatoriedade: a mesma chave dá sempre
 * o mesmo resultado.
 */
export function resultFor(
  accessKey: string,
  scenario: Scenario,
): EnrichmentCompleted['data'] {
  const month = Number(accessKey.slice(4, 6));
  const validMonth = month >= 1 && month <= 12;
  const year = validMonth ? `20${accessKey.slice(2, 4)}` : '2024';
  const monthText = validMonth ? accessKey.slice(4, 6) : '01';
  const cents = (Number(accessKey.slice(25, 34)) % 1_000_000) + 100;

  const data: EnrichmentCompleted['data'] = {
    accessKey,
    cnpj: accessKey.slice(6, 20),
    amount: (cents / 100).toFixed(2),
    issueDate: `${year}-${monthText}-15T12:00:00-03:00`,
    cancelled: scenario === 'cancelled',
  };
  if (scenario === 'incomplete') delete data.cnpj;
  return data;
}
