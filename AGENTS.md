# AGENTS.md

Contexto e regras de trabalho para agentes de IA (e pessoas) neste repositório. A documentação do projeto está em `README.md` (português) e `README.en.md` (inglês).

## O que é

Um serviço NestJS que recebe a chave de acesso (44 dígitos) de uma nota fiscal, grava a nota como `ANALISE`, pede o enriquecimento a um provedor externo **por mensagens** e só então aprova (`APROVADA`) ou rejeita (`REJEITADA`) a nota. A resposta do provedor pode chegar mais de uma vez. Stack: Node.js 22, NestJS 12 (ESM), TypeScript strict, PostgreSQL, Prisma 7, Docker.

## Comandos

```bash
npm ci                    # instala e gera o cliente do Prisma (postinstall)
npm test                  # testes unitários, rápidos, sem Docker
npm run test:e2e          # testes e2e contra um PostgreSQL real (precisa de Docker; Testcontainers)
npm run test:all          # os dois
npm run typecheck && npm run lint && npm run build
docker compose up --build # API + PostgreSQL + provedor simulado (API :3000, banco 127.0.0.1:5433)
npm run smoke             # com o compose no ar: cria uma nota de cada cenário e confere os desfechos (curl + node)
```

Antes de dizer que uma mudança está pronta, rode `npm run typecheck && npm run lint && npm run test:all`. O CI (`.github/workflows/ci.yml`) roda esses comandos mais o `npm run smoke`; se mudar um script, confira o workflow (o teste `src/ci.spec.ts` pega scripts que sumiram).

## Arquitetura (a regra é garantida por `src/architecture.spec.ts`)

```
interfaces ──► application ──► domain ◄── infrastructure
```

- `src/domain/`: puro. `Invoice` (máquina de estados), `evaluateResult`, `validateAccessKey`. Não importa nada de fora dele.
- `src/application/`: casos de uso (`CreateInvoice`, `GetInvoice`, `ApplyEnrichmentResult`, `PublishOutbox`), portas em `ports/`, contratos das mensagens em `messages/`. Não conhece banco nem HTTP. Pode usar `@nestjs/common` (`@Injectable`, `Logger`) e `config/`.
- `src/infrastructure/`: adapters. **Todo o SQL fica aqui** (`persistence/`), além da fila em tabela (`queue/`).
- `src/interfaces/`: o controller HTTP e os workers (relay do outbox, consumidor do resultado). Chamam casos de uso e nunca tocam no banco.
- `src/simulated-provider/`: faz o papel do provedor externo, só pela fila. Nada pode importá-lo.

Ao acrescentar comportamento, ponha a regra no domínio, o fluxo num caso de uso e o SQL atrás de um método de repositório com nome que revele a intenção.

## Invariantes: não quebre

- A nota e a mensagem de ida são gravadas em **uma transação** (*transactional outbox*). O request nunca publica e nunca aprova.
- Uma nota por chave de acesso: `UNIQUE(access_key)` mais `INSERT … ON CONFLICT DO NOTHING`.
- A mensagem de volta não cria nota. Chave desconhecida → confirma (`ack`) e não grava nada.
- O consumo é idempotente: inbox pela chave `messageId`, trava `FOR UPDATE` na nota e guarda de estado, tudo numa transação. O `ack` só depois do commit.
- `APROVADA` e `REJEITADA` são estados finais. `cancelled` ausente rejeita; nunca presuma `false`.
- Dinheiro é **texto** decimal (`"1500.00"`), nunca número JSON. Datas em ISO-8601 com fuso.
- O banco garante a consistência com restrições `CHECK` (veja a migration `init`). Nunca edite uma migration já aplicada; crie outra.

## Convenções

- **Idioma:** identificadores, banco, campos da API e mensagens de commit em inglês. Só `ANALISE`, `APROVADA` e `REJEITADA` ficam em português. Comentários, textos de `message` dos erros e documentação são em português.
- **Commits:** Conventional Commits em inglês (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
- **ESM:** imports relativos terminam em `.js`; use `import.meta.dirname`, não `__dirname`; mocks são `vi.fn()` (Vitest), não Jest.
- TypeScript strict. `no-explicit-any` é erro de lint; sem `@ts-ignore` e sem `console.*` em código de produção. Os logs são uma linha de JSON por evento, com eventos nomeados (`invoice.created`, …); `LOG_FORMAT=pretty` para ler localmente.
- **Erros:** todo erro HTTP sai como `{ code, message }` pelo filtro global (`src/interfaces/http/http-error.filter.ts`). Um erro novo de domínio lança `HttpException` com `{ code, message }`; **nunca** devolva ao cliente o texto de uma exceção (vai só para o log). `describeError` roda dentro de `catch`, então nunca pode lançar.
- **Logs e privacidade:** nunca registre (em log ou em `last_error`) CNPJ, valor, data de emissão, corpo de requisição nem a chave de acesso inteira; use `maskAccessKey`. Todo texto de erro passa por `describeError` (redige chaves, CNPJ e linhas do PostgreSQL; remove caminhos e trechos de código). Todo evento novo entra em `src/application/log-events.ts` e no quadro de eventos de `docs/observabilidade.md` (e `docs/observability.md`), e precisa ser exercitado em `test/log-privacy.e2e-spec.ts`, que falha se algo sensível vazar.
- **Documentação da API:** `docs/openapi.yaml` (OpenAPI 3.0, escrito à mão, contract-first) é a documentação. Mudou rota, campo, status ou texto de erro? Atualize-o: `src/openapi.spec.ts` (coerência interna) e `test/openapi-contract.e2e-spec.ts` (executa cada exemplo contra a API real) falham se divergir. A UI (`/docs`) só liga com `DOCS_ENABLED=true`.
- **Configuração HTTP:** `helmet`, o limite do corpo (10 KB) e o filtro de erros ficam em `src/configure-app.ts`, usado pelo `main.ts` **e** pelos testes e2e. Não configure nada só no `main.ts`: os e2e não o veriam (só o `npm run smoke` passa pelo `main.ts` real).
- **Imagem:** autocontida e somente leitura. Nada é baixado nem gravado na subida (o motor do Prisma é baixado no build). Se mexer no `Dockerfile` ou no `docker-compose.yml`, rode o `npm run smoke`; `src/ci.spec.ts` guarda o endurecimento.
- Toda variável de ambiente nova entra no `.env.example` **e** na tabela de configuração dos dois READMEs (`src/readme.spec.ts` falha se uma variável do `.env.example` faltar em algum deles).

## Regras de teste

- Teste contra um **PostgreSQL real**. Mock de banco não prova nada sobre restrições, transações ou locks.
- **Sem `sleep`.** O tempo é simulado movendo `locked_until` / `available_at` no banco e chamando `processBatch()` dos workers direto. Os workers ficam desligados nos testes e2e (`WORKERS_ENABLED=false`); só `test/scheduled-pipeline.e2e-spec.ts` os liga, para provar que o pipeline roda sozinho.
- Cada arquivo e2e roda num **banco próprio**, clonado de um modelo já migrado (`test/helpers/test-database.ts`, `test/setup/global-setup.ts`). Não compartilhe estado entre arquivos.
- **Um teste novo só é confiável depois que falha quando a proteção que ele cobre é removida** (checagem por mutação). Se remover `ON CONFLICT`, `FOR UPDATE`, `SKIP LOCKED` ou um `CHECK` não quebra nenhum teste, escreva o teste que falta.
- Não esconda instabilidade com `retry`. Descubra a causa.

## Armadilhas

- O `package.json` desliga a telemetria do Scarf (`scarfSettings.enabled: false`), dependência do `swagger-ui-dist`: não remova. O Dockerfile instala com `--ignore-scripts`, então ela nem roda na imagem.
- `src/generated/` (cliente do Prisma) é ignorado pelo git e criado por `npm ci` / `npm run prisma:generate`. Um checkout sem ele não compila.
- Para regenerar o `package-lock.json`, use o npm 11 (`npx npm@11 install`): o npm 10 falha ao resolver a árvore (`edgesOut`). O `npm ci` foi verificado com o npm 10.
- O `UPDATE … RETURNING` do PostgreSQL não garante a ordem das linhas; o `claim` da fila reordena com um CTE.
- Em WSL2 e máquinas virtuais o relógio pode saltar para trás (~2 s), o que pode causar uma falha e2e rara em colunas carimbadas com `now()`. Veja a seção de solução de problemas do README.

## Regras de trabalho para agentes

- Não faça commit nem push sem pedido explícito. Deixe as mudanças no working tree para revisão.
- Nunca commite segredos, tokens nem um `.env` com credenciais. As únicas credenciais do repositório são os padrões de desenvolvimento local em `docker-compose.yml` / `.env.example`.
- Mantenha `README.md` e `README.en.md` sincronizados (mesmas seções, mesmos blocos de código, mesmas chaves de exemplo); `src/readme.spec.ts` falha se divergirem.
- Não renomeie nem reorganize as camadas sem atualizar `src/architecture.spec.ts` e este arquivo.
- Relate o que você verificou e o que não verificou. Se um passo foi pulado ou um teste falha, diga.
