export const ACCESS_KEY_LENGTH = 44;

export type InvalidAccessKeyCode =
  | 'access_key_missing'
  | 'access_key_invalid_length'
  | 'access_key_not_numeric'
  | 'access_key_invalid_check_digit';

export type AccessKeyValidation =
  | { valid: true; accessKey: string }
  | { valid: false; code: InvalidAccessKeyCode };

/**
 * Dígito verificador (módulo 11) dos 43 primeiros dígitos da chave de acesso.
 * Pesos de 2 a 9, da direita para a esquerda, reiniciando em 2.
 * Resto 0 ou 1 resulta em DV 0; nos demais casos, DV = 11 - resto.
 */
export function calculateCheckDigit(base: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    sum += Number(base[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

/** Valida formato (44 dígitos) e DV. Formato, não regra de negócio (D4). */
export function validateAccessKey(value: unknown): AccessKeyValidation {
  if (typeof value !== 'string' || value.length === 0) {
    return { valid: false, code: 'access_key_missing' };
  }
  if (value.length !== ACCESS_KEY_LENGTH) {
    return { valid: false, code: 'access_key_invalid_length' };
  }
  if (!/^\d+$/.test(value)) {
    return { valid: false, code: 'access_key_not_numeric' };
  }
  const base = value.slice(0, ACCESS_KEY_LENGTH - 1);
  const checkDigit = Number(value[ACCESS_KEY_LENGTH - 1]);
  if (calculateCheckDigit(base) !== checkDigit) {
    return { valid: false, code: 'access_key_invalid_check_digit' };
  }
  return { valid: true, accessKey: value };
}
