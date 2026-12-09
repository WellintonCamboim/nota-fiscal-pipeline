import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Regra de dependência (D16): as setas apontam para dentro.
 *
 *   interfaces ──► application ──► domain ◄── infrastructure
 *
 * - domain: puro. Não importa nada de fora dele (nem Nest, nem Prisma).
 * - application: orquestra o domínio por portas. Não conhece banco, HTTP nem as
 *   camadas de fora. Usa só @nestjs/common (injeção e Logger) e a configuração.
 * - infrastructure: implementa as portas. Não conhece as interfaces.
 * - interfaces: HTTP e workers. Chamam casos de uso; não tocam no banco.
 * - simulated-provider: faz o papel do provedor externo, só pela fila. Ninguém
 *   depende dele (a regra vale porque nenhuma outra camada o permite).
 */
const SRC = resolve(import.meta.dirname);

const LAYERS = [
  'domain',
  'application',
  'infrastructure',
  'interfaces',
  'simulated-provider',
] as const;
type Layer = (typeof LAYERS)[number];

/** Camadas que cada camada pode importar (além dela mesma). */
const ALLOWED_LAYERS: Record<Layer, readonly string[]> = {
  domain: [],
  application: ['domain', 'config'],
  infrastructure: ['domain', 'application', 'config', 'generated'],
  interfaces: ['domain', 'application', 'config'],
  // Simula um sistema externo: fala com o resto só pelas portas e pelos contratos.
  'simulated-provider': ['application', 'config', 'interfaces'],
};

/** Pacotes externos que cada camada pode importar (prefixos). */
const ALLOWED_PACKAGES: Record<Layer, readonly string[]> = {
  domain: [],
  application: ['@nestjs/common', 'node:'],
  infrastructure: ['@nestjs/', '@prisma/', 'pg', 'node:'],
  interfaces: ['@nestjs/', 'express', 'node:'],
  'simulated-provider': ['@nestjs/', 'node:'],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === 'generated' ? [] : sourceFiles(path);
    }
    // Specs podem importar helpers de teste; a regra vale para o código de produção.
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(
    (match) => match[1],
  );
}

const violations: string[] = [];
const seen = new Set<Layer>();

for (const layer of LAYERS) {
  for (const file of sourceFiles(join(SRC, layer))) {
    seen.add(layer);
    for (const specifier of importsOf(file)) {
      const where = `${relative(SRC, file)} importa '${specifier}'`;
      if (specifier.startsWith('.')) {
        const target = relative(SRC, resolve(dirname(file), specifier));
        const targetLayer = target.split('/')[0];
        if (
          targetLayer !== layer &&
          !ALLOWED_LAYERS[layer].includes(targetLayer)
        ) {
          violations.push(
            `${where} (camada '${layer}' não pode depender de '${targetLayer}')`,
          );
        }
      } else if (
        !ALLOWED_PACKAGES[layer].some((p) => specifier.startsWith(p))
      ) {
        violations.push(`${where} (pacote não permitido na camada '${layer}')`);
      }
    }
  }
}

describe('arquitetura: regra de dependência', () => {
  it.each(LAYERS)('a camada %s existe e tem código', (layer) => {
    expect(seen.has(layer)).toBe(true);
  });

  it('nenhuma camada importa o que não deve', () => {
    expect(violations).toEqual([]);
  });
});
