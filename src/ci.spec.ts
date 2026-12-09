import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * O workflow do GitHub Actions só roda no GitHub, então quem o quebra não percebe
 * localmente. Estes testes pegam o que dá para pegar sem executá-lo: scripts que
 * sumiram, permissões ampliadas por acidente e jobs removidos.
 */
const ROOT = resolve(import.meta.dirname, '..');
const read = (file: string): string =>
  readFileSync(resolve(ROOT, file), 'utf8');

const workflow = read('.github/workflows/ci.yml');
const scripts = (
  JSON.parse(read('package.json')) as { scripts: Record<string, string> }
).scripts;

describe('CI (GitHub Actions)', () => {
  it('todo `npm run <script>` do workflow existe no package.json', () => {
    const cited = [...workflow.matchAll(/run: npm run ([\w:-]+)/g)].map(
      (m) => m[1],
    );

    expect(cited.length).toBeGreaterThanOrEqual(4);
    for (const script of cited) {
      expect(scripts, `npm run ${script}`).toHaveProperty(script);
    }
  });

  it('o `npm test` e o `npm ci` do workflow têm o que rodar', () => {
    expect(workflow).toMatch(/run: npm test$/m);
    expect(scripts).toHaveProperty('test');
    expect(existsSync(resolve(ROOT, 'package-lock.json'))).toBe(true);
  });

  it('o teste de fumaça citado existe e o script npm aponta para ele', () => {
    expect(scripts.smoke).toContain('scripts/smoke.sh');
    expect(existsSync(resolve(ROOT, 'scripts/smoke.sh'))).toBe(true);
  });

  it('as permissões são só de leitura: nenhuma escrita é concedida', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });

  it('roda em push na main e em pull request', () => {
    expect(workflow).toMatch(
      /^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:/m,
    );
  });

  it('mantém os três jobs: qualidade, e2e e compose com teste de fumaça', () => {
    const jobs = [...workflow.matchAll(/^ {2}([a-z0-9_-]+):$/gm)].map(
      (m) => m[1],
    );

    expect(jobs).toEqual(expect.arrayContaining(['quality', 'e2e', 'compose']));
  });

  it('usa o Node 22, a mesma linha que o projeto declara', () => {
    expect(workflow).toContain('node-version: 22');
    expect(read('package.json')).toContain('"node": "^22');
  });

  it('o job do compose sempre desmonta a stack, mesmo se algo falhar', () => {
    expect(workflow).toMatch(/if: always\(\)\n\s+run: docker compose down -v/);
  });
});
