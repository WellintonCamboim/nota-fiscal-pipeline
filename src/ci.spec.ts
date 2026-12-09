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

describe('docker-compose.yml e Dockerfile: endurecimento', () => {
  const compose = read('docker-compose.yml');
  const dockerfile = read('Dockerfile');
  /** O trecho do serviço `api` (do seu título até o próximo bloco de nível 1). */
  const apiBlock = compose.slice(
    compose.indexOf('\n  api:'),
    compose.indexOf('\nvolumes:'),
  );

  it('a API roda com sistema de arquivos somente leitura (só /tmp gravável)', () => {
    expect(apiBlock).toMatch(/^ {4}read_only: true$/m);
    expect(apiBlock).toMatch(/tmpfs:\n\s+- \/tmp$/m);
  });

  it('a API não tem nenhuma capability e não pode ganhar privilégios', () => {
    expect(apiBlock).toMatch(/cap_drop:\n\s+- ALL$/m);
    expect(apiBlock).toContain('no-new-privileges:true');
    expect(compose).not.toMatch(/privileged:\s*true/);
  });

  it('os serviços reiniciam sozinhos se caírem', () => {
    expect(apiBlock).toMatch(/restart: unless-stopped/);
    expect(compose.slice(0, compose.indexOf('\n  api:'))).toMatch(
      /restart: unless-stopped/,
    );
  });

  it('o banco só escuta em 127.0.0.1 (a senha é de desenvolvimento)', () => {
    expect(compose).toMatch(/"127\.0\.0\.1:\$\{DB_HOST_PORT:-5433\}:5432"/);
  });

  it('os logs de cada serviço têm rotação (senão o Docker os guarda sem limite)', () => {
    expect(compose).toMatch(
      /x-logging: &logging\n\s+driver: json-file\n\s+options:\n\s+max-size: "10m"\n\s+max-file: "3"/,
    );
    const dbBlock = compose.slice(
      compose.indexOf('\n  db:'),
      compose.indexOf('\n  api:'),
    );
    expect(dbBlock).toContain('logging: *logging');
    expect(apiBlock).toContain('logging: *logging');
  });

  it('o .env.example reproduz a demonstração do compose (quem o copia não desliga o provedor nem a UI)', () => {
    const example = read('.env.example');

    expect(example).toMatch(/^SIMULATED_PROVIDER=true$/m);
    expect(example).toMatch(/^DOCS_ENABLED=true$/m);
  });

  it('a imagem leva a especificação OpenAPI que a UI serve', () => {
    expect(dockerfile).toContain('COPY docs/openapi.yaml ./docs/openapi.yaml');
  });

  it('a instalação da imagem não roda scripts de pacotes (telemetria do Scarf, entre outros)', () => {
    expect(dockerfile).toMatch(/npm ci --omit=dev --ignore-scripts/);
  });

  it('o package.json desliga a telemetria do Scarf (dependência do swagger-ui-dist)', () => {
    const pkg = JSON.parse(read('package.json')) as {
      scarfSettings?: { enabled?: boolean };
    };

    expect(pkg.scarfSettings?.enabled).toBe(false);
  });

  it('o compose liga a documentação interativa (o ambiente de demonstração)', () => {
    expect(apiBlock).toMatch(/DOCS_ENABLED: \$\{DOCS_ENABLED:-true\}/);
  });

  it('o processo da imagem não é root', () => {
    expect(dockerfile).toMatch(/^USER node$/m);
  });

  it('a imagem é autocontida: o motor do Prisma é baixado no build, não na subida', () => {
    expect(dockerfile).toContain('npm rebuild @prisma/engines');
    expect(dockerfile).toMatch(/CHECKPOINT_DISABLE=1/);
  });

  it('a subida não usa npx (que grava cache em disco e consulta a rede)', () => {
    const cmd = dockerfile
      .split('\n')
      .filter((line) => line.startsWith('CMD'))
      .join('\n');
    expect(cmd).toContain('./node_modules/.bin/prisma migrate deploy');
    expect(cmd).not.toContain('npx');
  });
});
