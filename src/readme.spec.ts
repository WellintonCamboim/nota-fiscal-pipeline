import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { LogEvents } from './application/log-events.js';
import { validateAccessKey } from './domain/access-key.js';
import { scenarioFor, type Scenario } from './simulated-provider/scenarios.js';

/**
 * A documentação é parte do produto: os dois READMEs (português e inglês) têm de
 * contar a mesma história, os links precisam funcionar e os exemplos precisam
 * ser verdadeiros. Estes testes impedem a divergência silenciosa.
 */
const ROOT = resolve(import.meta.dirname, '..');
const read = (file: string): string =>
  readFileSync(resolve(ROOT, file), 'utf8');

const docs = { pt: read('README.md'), en: read('README.en.md') } as const;
const languages = Object.keys(docs) as (keyof typeof docs)[];

const headings = (text: string, level: number): string[] =>
  [...text.matchAll(new RegExp(`^${'#'.repeat(level)} (.+)$`, 'gm'))].map(
    (m) => m[1],
  );

/** Como o GitHub gera o âncora de um título. */
const slug = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');

const fences = (text: string): string[] =>
  [...text.matchAll(/^```(\w*)$/gm)]
    // abertura e fechamento se alternam: fica só a linguagem de cada abertura
    .filter((_, index) => index % 2 === 0)
    .map((m) => m[1]);

const keys = (text: string): string[] => [
  ...new Set(text.match(/(?<!\d)\d{44}(?!\d)/g) ?? []),
];

describe('READMEs bilíngues', () => {
  it('cada um aponta para o outro no topo', () => {
    expect(docs.pt.split('\n').slice(0, 5).join('\n')).toContain(
      '(README.en.md)',
    );
    expect(docs.en.split('\n').slice(0, 5).join('\n')).toContain('(README.md)');
  });

  it('têm as mesmas seções, na mesma ordem (mesma quantidade de títulos)', () => {
    expect(headings(docs.en, 2)).toHaveLength(headings(docs.pt, 2).length);
    expect(headings(docs.en, 3)).toHaveLength(headings(docs.pt, 3).length);
  });

  it('têm os mesmos blocos de código, na mesma ordem (bash, json, mermaid…)', () => {
    expect(fences(docs.en)).toEqual(fences(docs.pt));
  });

  it('usam as mesmas chaves de exemplo', () => {
    expect(keys(docs.en).sort()).toEqual(keys(docs.pt).sort());
  });

  it.each(languages)(
    '[%s] todo link interno (#âncora) leva a um título existente',
    (lang) => {
      const anchors = new Set(
        [...headings(docs[lang], 2), ...headings(docs[lang], 3)].map(slug),
      );
      const links = [...docs[lang].matchAll(/\]\(#([^)]+)\)/g)].map(
        (m) => m[1],
      );

      expect(links.length).toBeGreaterThan(5);
      for (const link of links)
        expect(anchors, `âncora #${link}`).toContain(link);
    },
  );

  it.each(languages)(
    '[%s] todo título do sumário aparece como seção',
    (lang) => {
      const toc = [...docs[lang].matchAll(/^- \[(.+)\]\(#/gm)].map((m) => m[1]);
      const titles = headings(docs[lang], 2);

      expect(toc.length).toBeGreaterThan(5);
      for (const entry of toc) expect(titles).toContain(entry);
    },
  );
});

describe('exemplos dos READMEs são verdadeiros', () => {
  const exampleKeys = keys(docs.pt);

  it('toda chave de 44 dígitos citada tem formato e dígito verificador válidos', () => {
    expect(exampleKeys.length).toBeGreaterThanOrEqual(5);
    for (const key of exampleKeys) {
      expect(validateAccessKey(key), key).toMatchObject({ valid: true });
    }
  });

  it('as chaves citadas cobrem os cinco cenários do provedor simulado', () => {
    const scenarios = new Set<Scenario>(exampleKeys.map(scenarioFor));

    expect([...scenarios].sort()).toEqual(
      [
        'approved',
        'approved_twice',
        'cancelled',
        'incomplete',
        'silent',
      ].sort(),
    );
  });

  it('toda variável do .env.example está documentada nos dois READMEs', () => {
    const variables = [
      ...read('.env.example').matchAll(/^([A-Z][A-Z0-9_]+)=/gm),
    ].map((m) => m[1]);

    expect(variables.length).toBeGreaterThan(5);
    for (const lang of languages) {
      for (const variable of variables) {
        expect(docs[lang], `${variable} em README (${lang})`).toContain(
          variable,
        );
      }
    }
  });
});

describe('AGENTS.md e CLAUDE.md', () => {
  const agents = read('AGENTS.md');
  const scripts = (
    JSON.parse(read('package.json')) as { scripts: Record<string, string> }
  ).scripts;

  it('o CLAUDE.md importa o AGENTS.md na primeira linha (uma fonte só de regras)', () => {
    expect(read('CLAUDE.md').split('\n')[0].trim()).toBe('@AGENTS.md');
  });

  it('os dois READMEs apontam para o AGENTS.md', () => {
    for (const lang of languages) expect(docs[lang]).toContain('(AGENTS.md)');
  });

  it('todo `npm run <script>` citado existe no package.json', () => {
    const cited = [...agents.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);

    expect(cited.length).toBeGreaterThan(4);
    for (const script of cited)
      expect(scripts, `npm run ${script}`).toHaveProperty(script);
    expect(scripts).toHaveProperty('test'); // citado como `npm test`
  });

  it('todo caminho do repositório citado entre crases existe', () => {
    const paths = [
      ...agents.matchAll(
        /`((?:src|test|prisma|scripts|docs|\.github)\/[A-Za-z0-9_./-]+)`/g,
      ),
      ...agents.matchAll(/`([A-Za-z0-9_-]+\.(?:md|yml|json)|\.env\.example)`/g),
    ].map((m) => m[1]);

    expect(paths.length).toBeGreaterThan(8);
    for (const path of paths) {
      expect(existsSync(resolve(ROOT, path)), `caminho citado: ${path}`).toBe(
        true,
      );
    }
  });
});

describe('contrato de erros documentado', () => {
  const sourceText = (dir: string): string =>
    readdirSync(dir)
      .map((name) => {
        const path = resolve(dir, name);
        if (statSync(path).isDirectory())
          return name === 'generated' ? '' : sourceText(path);
        return name.endsWith('.ts') && !name.endsWith('.spec.ts')
          ? readFileSync(path, 'utf8')
          : '';
      })
      .join('\n');
  const source = sourceText(resolve(ROOT, 'src'));

  it.each(languages)(
    '[%s] todo `code` de erro citado na seção da API existe no código',
    (lang) => {
      const text = docs[lang];
      const start = text.indexOf(lang === 'pt' ? '## API HTTP' : '## HTTP API');
      const end = text.indexOf('\n## ', start + 5);
      const codes = [
        ...text.slice(start, end).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g),
      ].map((m) => m[1]);

      expect(codes.length).toBeGreaterThanOrEqual(10);
      for (const code of new Set(codes)) {
        expect(source, `code "${code}" (README ${lang})`).toContain(
          `'${code}'`,
        );
      }
    },
  );

  it('os dois READMEs documentam os mesmos códigos de erro', () => {
    const codes = (lang: 'pt' | 'en'): string[] => {
      const text = docs[lang];
      const start = text.indexOf(lang === 'pt' ? '## API HTTP' : '## HTTP API');
      const end = text.indexOf('\n## ', start + 5);
      return [
        ...new Set(
          [...text.slice(start, end).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(
            (m) => m[1],
          ),
        ),
      ].sort();
    };

    expect(codes('en')).toEqual(codes('pt'));
  });
});

describe('observabilidade documentada (docs/)', () => {
  const docFile = {
    pt: 'docs/observabilidade.md',
    en: 'docs/observability.md',
  } as const;
  const doc = (lang: 'pt' | 'en'): string => read(docFile[lang]);
  const events = Object.values(LogEvents) as string[];

  it.each(languages)(
    '[%s] o quadro de eventos documenta exatamente o catálogo do código',
    (lang) => {
      const text = doc(lang);

      for (const event of events) {
        expect(text, `evento ${event}`).toContain(`\`${event}\``);
      }
      // E o contrário: nenhum evento citado que o código não tenha (evento removido, nome errado).
      const cited = [
        ...text.matchAll(
          /`((?:invoice|outbox|provider|http|health)\.[a-z_.]+)`/g,
        ),
      ].map((m) => m[1]);
      expect(cited.length).toBeGreaterThanOrEqual(events.length);
      for (const event of new Set(cited)) {
        expect(
          events,
          `evento citado "${event}" não existe em LogEvents`,
        ).toContain(event);
      }
    },
  );

  it.each(languages)(
    '[%s] os eventos `<worker>.failed` citados correspondem aos workers do código',
    (lang) => {
      const text = doc(lang);
      const workers = ['outbox-relay', 'result-consumer', 'simulated-provider'];
      const code = [
        'src/interfaces/workers/outbox-relay.ts',
        'src/interfaces/workers/result-consumer.ts',
        'src/simulated-provider/simulated-provider.ts',
      ]
        .map((file) => read(file))
        .join('\n');

      for (const worker of workers) {
        expect(text, `${worker}.failed`).toContain(`\`${worker}.failed\``);
        expect(code, `workerName '${worker}'`).toContain(
          `workerName = '${worker}'`,
        );
      }
    },
  );

  it('as consultas SQL do roteiro são as mesmas nos dois idiomas', () => {
    const queries = (lang: 'pt' | 'en'): string[] =>
      [...doc(lang).matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1].trim());

    expect(queries('pt').length).toBeGreaterThanOrEqual(8);
    expect(queries('en')).toEqual(queries('pt'));
  });

  it('os dois documentos têm a mesma estrutura (títulos e blocos de código)', () => {
    expect(headings(doc('en'), 2)).toHaveLength(headings(doc('pt'), 2).length);
    expect(fences(doc('en'))).toEqual(fences(doc('pt')));
  });

  it('cada documento aponta para o outro idioma e volta ao README do seu idioma', () => {
    expect(doc('pt')).toContain('(observability.md)');
    expect(doc('en')).toContain('(observabilidade.md)');
    expect(doc('pt')).toContain('(../README.md#observabilidade)');
    expect(doc('en')).toContain('(../README.en.md#observability)');
  });

  it.each(languages)(
    '[%s] o README resume a observabilidade e aponta para o documento',
    (lang) => {
      expect(docs[lang]).toContain(`(${docFile[lang]})`);
    },
  );
});

describe('links relativos entre documentos', () => {
  const files = [
    'README.md',
    'README.en.md',
    'docs/observabilidade.md',
    'docs/observability.md',
    'AGENTS.md',
  ];

  it.each(files)(
    '[%s] todo link relativo aponta para um arquivo que existe',
    (file) => {
      const text = read(file);
      const dir = resolve(ROOT, file, '..');
      const links = [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
        .map((m) => m[1])
        .filter((target) => !/^[a-z]+:/i.test(target));

      for (const target of new Set(links)) {
        expect(existsSync(resolve(dir, target)), `${file} → ${target}`).toBe(
          true,
        );
      }
    },
  );
});
