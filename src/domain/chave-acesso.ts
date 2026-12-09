export const TAMANHO_CHAVE_ACESSO = 44;

export type CodigoChaveInvalida =
  | 'chave_ausente'
  | 'chave_comprimento_invalido'
  | 'chave_nao_numerica'
  | 'chave_dv_invalido';

export type ResultadoValidacaoChave =
  | { valida: true; chave: string }
  | { valida: false; codigo: CodigoChaveInvalida };

/**
 * Dígito verificador (módulo 11) dos 43 primeiros dígitos da chave de acesso.
 * Pesos de 2 a 9, da direita para a esquerda, reiniciando em 2.
 * Resto 0 ou 1 resulta em DV 0; nos demais casos, DV = 11 - resto.
 */
export function calcularDigitoVerificador(base: string): number {
  let soma = 0;
  let peso = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    soma += Number(base[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

/** Valida formato (44 dígitos) e DV. Formato, não regra de negócio (D4). */
export function validarChaveAcesso(valor: unknown): ResultadoValidacaoChave {
  if (typeof valor !== 'string' || valor.length === 0) {
    return { valida: false, codigo: 'chave_ausente' };
  }
  if (valor.length !== TAMANHO_CHAVE_ACESSO) {
    return { valida: false, codigo: 'chave_comprimento_invalido' };
  }
  if (!/^\d+$/.test(valor)) {
    return { valida: false, codigo: 'chave_nao_numerica' };
  }
  const base = valor.slice(0, TAMANHO_CHAVE_ACESSO - 1);
  const dv = Number(valor[TAMANHO_CHAVE_ACESSO - 1]);
  if (calcularDigitoVerificador(base) !== dv) {
    return { valida: false, codigo: 'chave_dv_invalido' };
  }
  return { valida: true, chave: valor };
}
