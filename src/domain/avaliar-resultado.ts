import { StatusNota } from './status-nota.js';

export type CodigoMotivo =
  'NOTA_CANCELADA' | 'CAMPO_AUSENTE' | 'CAMPO_INVALIDO';

export interface Motivo {
  codigo: CodigoMotivo;
  campo?: string;
  descricao: string;
}

/** Dados da mensagem de volta, ainda não confiáveis (vêm de fora do processo). */
export interface ResultadoEnriquecimento {
  cnpj?: unknown;
  valor?: unknown;
  dataEmissao?: unknown;
  cancelada?: unknown;
}

export interface DadosEnriquecidos {
  cnpj: string;
  valor: string;
  dataEmissao: Date;
}

export type Decisao =
  | { status: typeof StatusNota.APROVADA; dados: DadosEnriquecidos }
  | {
      status: typeof StatusNota.REJEITADA;
      motivos: Motivo[];
      motivoRejeicao: string;
    };

const CNPJ = /^\d{14}$/;
// numeric(15,2): até 13 dígitos inteiros e 2 decimais.
const VALOR = /^\d{1,13}(\.\d{1,2})?$/;
const DATA_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const ausente = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

const motivoAusente = (campo: string): Motivo => ({
  codigo: 'CAMPO_AUSENTE',
  campo,
  descricao: `Payload incompleto: campo '${campo}' ausente`,
});

const motivoInvalido = (campo: string): Motivo => ({
  codigo: 'CAMPO_INVALIDO',
  campo,
  descricao: `Campo '${campo}' inválido`,
});

/**
 * Decide o destino da nota a partir do resultado do provedor (R2 e R3).
 * Função pura. Acumula todos os motivos aplicáveis (D11).
 * `cancelada` ausente rejeita: nunca se presume "não cancelada" (D4).
 */
export function avaliarResultado(resultado: ResultadoEnriquecimento): Decisao {
  const motivos: Motivo[] = [];

  if (ausente(resultado.cancelada)) {
    motivos.push(motivoAusente('cancelada'));
  } else if (typeof resultado.cancelada !== 'boolean') {
    motivos.push(motivoInvalido('cancelada'));
  } else if (resultado.cancelada) {
    motivos.push({ codigo: 'NOTA_CANCELADA', descricao: 'Nota cancelada' });
  }

  let cnpj = '';
  if (ausente(resultado.cnpj)) {
    motivos.push(motivoAusente('cnpj'));
  } else if (typeof resultado.cnpj !== 'string' || !CNPJ.test(resultado.cnpj)) {
    motivos.push(motivoInvalido('cnpj'));
  } else {
    cnpj = resultado.cnpj;
  }

  let valor = '';
  if (ausente(resultado.valor)) {
    motivos.push(motivoAusente('valor'));
  } else if (
    typeof resultado.valor !== 'string' ||
    !VALOR.test(resultado.valor) ||
    Number(resultado.valor) <= 0
  ) {
    motivos.push(motivoInvalido('valor'));
  } else {
    valor = resultado.valor;
  }

  let dataEmissao = new Date(NaN);
  if (ausente(resultado.dataEmissao)) {
    motivos.push(motivoAusente('dataEmissao'));
  } else if (
    typeof resultado.dataEmissao !== 'string' ||
    !DATA_ISO.test(resultado.dataEmissao) ||
    Number.isNaN((dataEmissao = new Date(resultado.dataEmissao)).getTime())
  ) {
    motivos.push(motivoInvalido('dataEmissao'));
  }

  if (motivos.length > 0) {
    return {
      status: StatusNota.REJEITADA,
      motivos,
      motivoRejeicao: motivos.map((m) => m.descricao).join('; '),
    };
  }

  return {
    status: StatusNota.APROVADA,
    dados: { cnpj, valor, dataEmissao },
  };
}
