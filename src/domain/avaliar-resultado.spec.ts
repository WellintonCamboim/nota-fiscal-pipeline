import { avaliarResultado } from './avaliar-resultado.js';
import type { ResultadoEnriquecimento } from './avaliar-resultado.js';

const completo: ResultadoEnriquecimento = {
  cnpj: '12345678000195',
  valor: '1500.00',
  dataEmissao: '2024-11-20T14:30:00-03:00',
  cancelada: false,
};

describe('avaliarResultado', () => {
  describe('aprovação (R2)', () => {
    it('aprova resultado completo e não cancelado', () => {
      const decisao = avaliarResultado(completo);
      expect(decisao.status).toBe('APROVADA');
      if (decisao.status !== 'APROVADA') return;
      expect(decisao.dados.cnpj).toBe('12345678000195');
      expect(decisao.dados.valor).toBe('1500.00');
      expect(decisao.dados.dataEmissao.toISOString()).toBe(
        '2024-11-20T17:30:00.000Z',
      );
    });

    it.each([['1'], ['0.01'], ['1500'], ['9999999999999.99']])(
      'aceita valor %s',
      (valor) => {
        expect(avaliarResultado({ ...completo, valor }).status).toBe(
          'APROVADA',
        );
      },
    );

    it.each([['2024-11-20T14:30:00Z'], ['2024-11-20T14:30:00.123+00:00']])(
      'aceita data %s',
      (dataEmissao) => {
        expect(avaliarResultado({ ...completo, dataEmissao }).status).toBe(
          'APROVADA',
        );
      },
    );
  });

  describe('rejeição (R3)', () => {
    it('rejeita nota cancelada e grava o motivo', () => {
      const decisao = avaliarResultado({ ...completo, cancelada: true });
      expect(decisao).toMatchObject({
        status: 'REJEITADA',
        motivoRejeicao: 'Nota cancelada',
        motivos: [{ codigo: 'NOTA_CANCELADA' }],
      });
    });

    it.each(['cnpj', 'valor', 'dataEmissao', 'cancelada'] as const)(
      "rejeita quando '%s' está ausente, apontando o campo",
      (campo) => {
        const { [campo]: _removido, ...resto } = completo;
        expect(avaliarResultado(resto)).toMatchObject({
          status: 'REJEITADA',
          motivoRejeicao: `Payload incompleto: campo '${campo}' ausente`,
          motivos: [{ codigo: 'CAMPO_AUSENTE', campo }],
        });
      },
    );

    it.each([[null], [''], ['   ']])('trata %j como ausente', (vazio) => {
      expect(avaliarResultado({ ...completo, cnpj: vazio })).toMatchObject({
        status: 'REJEITADA',
        motivos: [{ codigo: 'CAMPO_AUSENTE', campo: 'cnpj' }],
      });
    });

    it.each([
      ['cnpj', '123'],
      ['cnpj', '1234567800019A'],
      ['cnpj', 12345678000195],
      ['valor', 'abc'],
      ['valor', '0'],
      ['valor', '0.00'],
      ['valor', '-10.00'],
      ['valor', '10.001'],
      ['valor', '1e3'],
      ['valor', 1500],
      ['dataEmissao', 'ontem'],
      ['dataEmissao', '2024-11-20'],
      ['dataEmissao', '2024-11-20T14:30:00'],
      ['dataEmissao', '2024-13-45T14:30:00Z'],
      ['dataEmissao', 1732123800000],
      ['cancelada', 'false'],
      ['cancelada', 0],
    ])("rejeita '%s' inválido (%j)", (campo, valor) => {
      expect(avaliarResultado({ ...completo, [campo]: valor })).toMatchObject({
        status: 'REJEITADA',
        motivoRejeicao: `Campo '${campo}' inválido`,
        motivos: [{ codigo: 'CAMPO_INVALIDO', campo }],
      });
    });

    it('rejeita resultado completamente vazio listando todos os campos', () => {
      const decisao = avaliarResultado({});
      expect(decisao.status).toBe('REJEITADA');
      if (decisao.status !== 'REJEITADA') return;
      expect(decisao.motivos.map((m) => m.campo)).toEqual([
        'cancelada',
        'cnpj',
        'valor',
        'dataEmissao',
      ]);
    });

    it('acumula todos os motivos aplicáveis (D11)', () => {
      const decisao = avaliarResultado({
        cnpj: '12345678000195',
        cancelada: true,
      });
      expect(decisao).toMatchObject({
        status: 'REJEITADA',
        motivoRejeicao:
          "Nota cancelada; Payload incompleto: campo 'valor' ausente; Payload incompleto: campo 'dataEmissao' ausente",
      });
    });

    it('nunca presume cancelada=false (D4)', () => {
      const { cancelada: _c, ...semCancelada } = completo;
      expect(avaliarResultado(semCancelada).status).toBe('REJEITADA');
    });
  });
});
