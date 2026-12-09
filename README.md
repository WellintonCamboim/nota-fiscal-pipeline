# nota-fiscal-pipeline

**Português** · [English](README.en.md)

[![CI](https://github.com/WellintonCamboim/nota-fiscal-pipeline/actions/workflows/ci.yml/badge.svg)](https://github.com/WellintonCamboim/nota-fiscal-pipeline/actions/workflows/ci.yml)

Serviço que recebe a **chave de acesso** de uma nota fiscal (44 dígitos), grava a nota incompleta e pede o enriquecimento a um **provedor externo** *por mensagens*. Só depois que o resultado volta a nota é aprovada ou rejeitada. Feito com a stack pedida (Node.js, NestJS, TypeScript, PostgreSQL e Docker) e **Prisma** como ORM. É a solução de um desafio técnico: um pipeline de entrada e enriquecimento.

- O request do cliente **nunca chama o provedor**: grava a nota e **registra** a mensagem de ida na **mesma transação** (*transactional outbox*); um *relay* a publica na fila logo depois. Por isso uma falha ao publicar não perde a nota nem a aprova.
- A resposta do provedor pode chegar **mais de uma vez**: o consumo é idempotente (*inbox* + guarda de estado).
- A fila é simulada numa **tabela do PostgreSQL**, com reentrega (provada em teste), espera exponencial e fila morta, atrás de uma porta que um broker real poderia substituir.

**Stack:** Node.js 22, NestJS 12, TypeScript, PostgreSQL 17, Docker e Docker Compose (as pedidas) · **Prisma 7** (ORM; SQL explícito onde a semântica do banco importa) · Vitest, Testcontainers e supertest (testes).

## Sumário

- [Checklist de entrega](#checklist-de-entrega)
- [Como subir](#como-subir)
- [Como rodar os testes](#como-rodar-os-testes)
- [O fluxo da nota](#o-fluxo-da-nota)
- [O contrato das duas mensagens](#o-contrato-das-duas-mensagens)
- [API HTTP](#api-http)
- [As regras do enunciado e onde são garantidas](#as-regras-do-enunciado-e-onde-são-garantidas)
- [Provedor simulado](#provedor-simulado)
- [Arquitetura](#arquitetura)
- [Segurança](#segurança)
- [Observabilidade](#observabilidade)
- [Decisões e trade-offs](#decisões-e-trade-offs)
- [Testes](#testes)
- [O que ficou de fora e por quê](#o-que-ficou-de-fora-e-por-quê)
- [Configuração](#configuração)
- [Uso de IA](#uso-de-ia)
- [Solução de problemas](#solução-de-problemas)

---

## Checklist de entrega

O que o desafio pede e onde encontrar:

| O desafio pede | Onde |
|---|---|
| README na raiz: como subir e como rodar os testes | [Como subir](#como-subir), [Como rodar os testes](#como-rodar-os-testes) |
| O fluxo da nota | [O fluxo da nota](#o-fluxo-da-nota) |
| O contrato das duas mensagens | [O contrato das duas mensagens](#o-contrato-das-duas-mensagens) |
| O que ficou de fora e por quê | [O que ficou de fora e por quê](#o-que-ficou-de-fora-e-por-quê) |
| O que a ferramenta gerou e o que foi corrigido | [Uso de IA](#uso-de-ia) |
| `docker compose` subindo a API e o PostgreSQL | `docker-compose.yml` e [Como subir](#como-subir) |
| Testes automatizados das regras (criação, aprovação, rejeição, mesma chave, mesma mensagem duas vezes) | [Testes](#testes) e [As regras do enunciado](#as-regras-do-enunciado-e-onde-são-garantidas) |
| A reentrega existe num teste | [Testes](#testes) (`message-queue.e2e`, `result-consumer.e2e`) |
| Provedor simulado, sem fornecedor real | [Provedor simulado](#provedor-simulado) |
| Sem segredo, token nem `.env` com credencial | [Configuração](#configuração): `.env.example` só com valores locais; `.gitignore` bloqueia `.env` |

---

## Como subir

**Requisitos:** Docker com Docker Compose. Nada mais.

```bash
docker compose up --build
```

Sobe o PostgreSQL e a API (as migrations são aplicadas na subida) e liga o **provedor simulado**. Para subir em segundo plano e só devolver o terminal quando tudo estiver saudável: `docker compose up --build -d --wait`. A API fica em `http://localhost:3000` e o banco em `127.0.0.1:5433` (só acessível da própria máquina).

Se alguma porta estiver ocupada, troque-as:

```bash
API_HOST_PORT=3001 DB_HOST_PORT=5434 docker compose up --build
```

Confira que subiu:

```bash
curl localhost:3000/health
# {"status":"ok","database":"up"}
```

### Experimente o fluxo completo

Crie uma nota e consulte-a alguns segundos depois. Nada é aprovado no request: o `POST` devolve `ANALISE`.

```bash
curl -s -X POST localhost:3000/invoices \
  -H 'content-type: application/json' \
  -d '{"accessKey":"35241112345678000195550010000001011000000017"}'
```

```json
{
  "id": "99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac",
  "accessKey": "35241112345678000195550010000001011000000017",
  "status": "ANALISE",
  "cnpj": null, "amount": null, "issueDate": null, "cancelled": null,
  "rejectionReason": null, "approvedAt": null, "rejectedAt": null,
  "createdAt": "2026-12-09T13:51:38.495Z", "updatedAt": "2026-12-09T13:51:38.495Z"
}
```

Depois de poucos segundos (use o `id` devolvido):

```bash
curl -s localhost:3000/invoices/99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac
```

```json
{
  "id": "99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac",
  "accessKey": "35241112345678000195550010000001011000000017",
  "status": "APROVADA",
  "cnpj": "12345678000195",
  "amount": "2.01",
  "issueDate": "2024-11-15T15:00:00.000Z",
  "cancelled": false,
  "rejectionReason": null,
  "approvedAt": "2026-12-09T13:51:39.892Z",
  "rejectedAt": null,
  "createdAt": "2026-12-09T13:51:38.495Z",
  "updatedAt": "2026-12-09T13:51:39.897Z"
}
```

Repetir o `POST` com a mesma chave devolve `200` com a **mesma nota** (e nenhuma mensagem nova). Para os outros desfechos (cancelada, incompleta, resposta duplicada, provedor que não responde), veja [Provedor simulado](#provedor-simulado).

Para parar e apagar os dados: `docker compose down -v`.

---

## Como rodar os testes

**Requisitos:** Node.js 22 e Docker (os testes e2e sobem um PostgreSQL descartável com Testcontainers).

```bash
npm ci               # instala e gera o cliente do Prisma (postinstall)
npm run test:all     # unitários + e2e
```

| Comando | O que roda |
|---|---|
| `npm test` | só os unitários (rápidos, **sem Docker**) |
| `npm run test:e2e` | só os e2e, com PostgreSQL real |
| `npm run test:all` | os dois |
| `npm run test:cov` / `npm run test:e2e:cov` | cobertura (relatórios separados) |
| `npm run typecheck && npm run lint && npm run build` | tipos, lint (com regras de tipo) e build |
| `npm run smoke` | com o `docker compose` no ar: cria uma nota de cada [cenário](#provedor-simulado) e confere os desfechos, só por HTTP (usa `curl` e `node`; `API_HOST_PORT` muda a porta) |

Os e2e ficam silenciosos; para ver os logs do Nest: `E2E_LOGS=1 npm run test:e2e`. Veja também a nota sobre o relógio em [Solução de problemas](#solução-de-problemas).

---

## O fluxo da nota

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente
    participant API as API
    participant DB as PostgreSQL
    participant R as Relay do outbox
    participant Q as Fila (tabela)
    participant P as Provedor (simulado)
    participant K as Consumidor

    C->>API: POST /invoices { accessKey }
    API->>DB: uma transação: INSERT nota (ANALISE) + INSERT outbox
    API-->>C: 201 { status: ANALISE }
    R->>DB: lê o outbox pendente (SKIP LOCKED)
    R->>Q: publica a mensagem de ida
    R->>DB: marca como publicada (ou agenda nova tentativa)
    P->>Q: consome a ida
    P->>Q: publica a mensagem de volta
    K->>Q: claim
    K->>DB: uma transação: trava a nota, registra na inbox, decide, grava
    K->>Q: ack (ou nack, e a fila reentrega)
```

```mermaid
stateDiagram-v2
    [*] --> ANALISE: POST /invoices
    ANALISE --> APROVADA: resultado completo e não cancelado
    ANALISE --> REJEITADA: cancelado, ou dado ausente ou inválido
    APROVADA --> [*]
    REJEITADA --> [*]
```

1. **Entrada.** O `POST` valida a chave (44 dígitos e dígito verificador módulo 11), cria a nota em `ANALISE`, sem data de aprovação, e grava a mensagem de ida no *outbox*, **na mesma transação**. Responde `201`. Se a gravação do outbox falhar, a nota também não é gravada (sem nota órfã) e o cliente pode tentar de novo.
2. **Publicação.** O *relay* lê o outbox e publica na fila. Se a publicação falhar, a mensagem continua pendente e é tentada de novo com espera exponencial: **falha ao publicar não perde a nota nem a aprova**.
3. **Enriquecimento.** O provedor (externo) consome a mensagem de ida e publica a de volta. Aqui ele é simulado.
4. **Decisão.** O consumidor aplica a mensagem de volta numa transação: trava a nota pela chave, registra o `messageId` na *inbox*, deixa a nota decidir e grava.
   - Chave que não existe: a mensagem é confirmada e **nada é gravado** (a volta não cria nota).
   - `messageId` já registrado: é reentrega, **nada muda**.
   - Nota já decidida: o resultado novo é ignorado (estados finais são imutáveis).
   - Senão: `APROVADA` se trouxe CNPJ, valor e data e **não** está cancelada (e o campo `cancelled` veio); caso contrário `REJEITADA`, com o motivo gravado.

---

## O contrato das duas mensagens

As duas trafegam pela fila (tópicos `invoice.enrichment.requested` e `invoice.enrichment.completed`) no mesmo envelope: `messageId` (UUID), `type`, `version` (`1`), `occurredAt` e `data`. Abaixo, mensagens reais do fluxo acima.

### Ida: `invoice.enrichment.requested`

Leva o id da nota e a chave de acesso.

```json
{
  "messageId": "02404bfa-a3f4-441b-a386-e949ec1ae4dc",
  "type": "invoice.enrichment.requested",
  "version": 1,
  "occurredAt": "2026-12-09T13:51:38.533Z",
  "data": {
    "invoiceId": "99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac",
    "accessKey": "35241112345678000195550010000001011000000017"
  }
}
```

### Volta: `invoice.enrichment.completed`

Traz a **mesma chave**, o CNPJ, o valor, a data e se a nota está cancelada.

```json
{
  "messageId": "e48b890d-a73f-46f4-8239-ee35b2d7a54b",
  "type": "invoice.enrichment.completed",
  "version": 1,
  "occurredAt": "2026-12-09T13:51:38.915Z",
  "data": {
    "accessKey": "35241112345678000195550010000001011000000017",
    "cnpj": "12345678000195",
    "amount": "2.01",
    "issueDate": "2024-11-15T12:00:00-03:00",
    "cancelled": false
  }
}
```

| Campo de `data` | Regra |
|---|---|
| `accessKey` | **Obrigatório** no envelope: é por ela que a nota é achada. Chave desconhecida encerra o consumo sem gravar. |
| `cnpj` | 14 dígitos. Ausente ou inválido → `REJEITADA`. |
| `amount` | **Texto decimal** (`"1500.00"`), nunca número JSON: dinheiro não passa por ponto flutuante. Até 13 inteiros e 2 decimais, maior que zero. |
| `issueDate` | ISO-8601 **com fuso** (`Z` ou `±hh:mm`), data real. |
| `cancelled` | Booleano. **Ausente também rejeita**: nunca se presume "não cancelada". |

**Idempotência.** O enunciado não define um identificador para a mensagem; o `messageId` é a adição que torna "a mesma mensagem" identificável. Ele é a chave de deduplicação do consumidor: a mesma mensagem entregue de novo (o broker é *at-least-once*) não muda a nota outra vez. Se um provedor reenviasse o mesmo resultado com um `messageId` **novo**, a segunda linha de defesa agiria: a nota já está decidida e o resultado é ignorado.

**Mensagem malformada** (sem `messageId` UUID, sem `data.accessKey`, `type` ou `version` inesperados) é diferente de resultado incompleto: não há como processá-la nem deduplicá-la, então vai direto para a **fila morta** (`DEAD`) com o motivo em `last_error`, sem tocar em nenhuma nota. Já `cnpj`, `amount`, `issueDate` ou `cancelled` ausentes ou inválidos são **resultado incompleto** e rejeitam a nota.

---

## API HTTP

| Método e rota | Resposta |
|---|---|
| `POST /invoices` com `{ "accessKey": "…44 dígitos…" }` | `201` nota criada · `200` a chave já existia (devolve a mesma nota, sem nova mensagem) · `400` chave inválida |
| `GET /invoices/:id` | `200` nota · `404` não encontrada · `400` id que não é UUID |
| `GET /health` | `200` com o banco ativo · `503` com o banco fora |

**Todo erro da API** tem o mesmo formato, `{ "code": …, "message": … }`, e nada além disso. Erros de chave (`400`):

| `code` | Quando |
|---|---|
| `access_key_missing` | sem corpo, sem a chave, ou não é texto |
| `access_key_invalid_length` | não tem 44 caracteres |
| `access_key_not_numeric` | tem algo além de dígitos |
| `access_key_invalid_check_digit` | o dígito verificador (módulo 11) não confere |

Outros erros, no mesmo formato:

| `code` | Status | Quando |
|---|---|---|
| `invoice_not_found` | `404` | não existe nota com esse id |
| `invalid_invoice_id` | `400` | o id não é um UUID |
| `bad_request` | `400` | requisição que o framework recusa antes do nosso código (por exemplo, JSON malformado) |
| `not_found` | `404` | rota ou método inexistente |
| `payload_too_large` | `413` | corpo acima de 10 KB |
| `internal_error` | `500` | erro inesperado; **nunca** traz detalhe, que vai só para o log |
| `database_unavailable` | `503` | o `/health` não alcança o banco |

`code` é estável e em inglês; `message` é texto para humanos, em português. O texto de parsers e do framework nunca é repassado ao cliente.

---

## As regras do enunciado e onde são garantidas

| Regra | Como é garantida |
|---|---|
| **R1** A nota nasce em `ANALISE`, sem data de aprovação | `CreateInvoice` cria a nota em `ANALISE`; um `CHECK` no banco proíbe `approved_at` em nota em análise. |
| **R2** Só vai para `APROVADA` com CNPJ, valor e data, e **não** cancelada | `Invoice.apply()` / `evaluateResult()` (domínio puro). Um `CHECK` no banco exige esses campos e `cancelled = false` para `APROVADA`. |
| **R3** Cancelado ou incompleto → `REJEITADA`, com o motivo | O mesmo código; os motivos se acumulam (ex.: `Nota cancelada; Payload incompleto: campo 'amount' ausente`). O banco exige `rejection_reason` em `REJEITADA`. |
| **R4** A volta não cria nota; chave inexistente encerra sem gravar | `lockByAccessKey` devolve nada → `ack` sem gravar (nem inbox). |
| **R5** A mesma chave não gera duas notas | `UNIQUE (access_key)` + `INSERT … ON CONFLICT DO NOTHING`: o banco decide quem cria, inclusive com requisições simultâneas. |
| **R6** A mesma mensagem de volta, entregue de novo, não muda a nota | *Inbox*: `messageId` como chave primária, inserido na mesma transação que a decisão. |
| **R7** Falha ao publicar não perde a nota nem a aprova no request | *Transactional outbox*: nota e mensagem na mesma transação; o request não publica nem aprova nada; o relay tenta de novo com backoff. |

---

## Provedor simulado

O enunciado pede para **simular o provedor publicando a mensagem de volta**, sem integrar fornecedor real. O `SimulatedProvider` faz isso **só pela fila**, como um processo externo faria: consome a mensagem de ida e publica a de volta. O request do cliente nunca o chama.

> **Onde ele roda.** O enunciado diz que o provedor *não faz parte do seu processo*. Aqui o simulador é um *worker* à parte, mas roda **dentro do mesmo container da API** por simplicidade; ele só se comunica pela fila (porta `MessageQueue`) e não é importado por nenhuma outra camada (a regra é verificada por teste). Colocá-lo num container próprio não exigiria mudar o código dos demais componentes.

No `docker compose` ele já vem ligado (`SIMULATED_PROVIDER=true`); fora dele fica desligado. O **cenário** é escolhido pelo **último dígito do código numérico da chave** (o dígito logo antes do dígito verificador), e os dados vêm da própria chave (CNPJ nas posições 7 a 20, ano e mês nas 3 a 6, valor a partir do número da nota). Sem aleatoriedade: a mesma chave dá sempre o mesmo resultado.

| Chave (pronta para colar) | Cenário | Resultado esperado |
|---|---|---|
| `35241112345678000195550010000001011000000017` | aprovada | `APROVADA` |
| `35241112345678000195550010000001061000000064` | aprovada, resposta **entregue duas vezes** | `APROVADA`; a cópia é ignorada (a inbox registra uma só) |
| `35241112345678000195550010000001071000000070` | cancelada | `REJEITADA`: `Nota cancelada` |
| `35241112345678000195550010000001081000000085` | incompleta (sem CNPJ) | `REJEITADA`: `Payload incompleto: campo 'cnpj' ausente` |
| `35241112345678000195550010000001091000000090` | o provedor não responde | segue em `ANALISE` |

Regra geral: dígito `6` = duplicada, `7` = cancelada, `8` = incompleta, `9` = silenciosa, qualquer outro = aprovada. Para fabricar outras chaves, mude o código (e recalcule o dígito verificador).

---

## Arquitetura

**Monolito modular**, em quatro camadas, com a dependência apontando para dentro (hexagonal enxuto):

```
interfaces ──► application ──► domain ◄── infrastructure
(HTTP, workers)  (casos de uso,   (regras      (adapters das portas:
                  portas)          puras)       Prisma/SQL, fila em tabela)
```

```
src/
  domain/            Invoice (máquina de estados), evaluateResult, validateAccessKey. Puro.
  application/
    ports/           repositórios, unidade de trabalho, MessageQueue
    use-cases/       CreateInvoice, GetInvoice, ApplyEnrichmentResult, PublishOutbox
    messages/        contratos das duas mensagens e tópicos
  infrastructure/    persistence/ (Prisma e o SQL), queue/ (fila em tabela), health/
  interfaces/        http/ (controller), workers/ (relay do outbox, consumidor)
  simulated-provider/  o provedor simulado (faz o papel de um sistema externo)
  config/            variáveis de ambiente
```

- **A regra de dependência é verificada por um teste** (`src/architecture.spec.ts`): o domínio não importa nada de fora; a aplicação não conhece banco nem HTTP; a infraestrutura não conhece as interfaces; ninguém importa o provedor simulado. Cada violação foi provada com uma mutação.
- **Por que monolito e não microsserviços:** o *outbox* só funciona se a nota e a mensagem entram na **mesma transação do mesmo banco**; dividir a API e o consumidor em serviços com bancos próprios quebraria a garantia de R7. É um único contexto de negócio, uma equipe, um banco. A fronteira distribuída real é o **provedor**, que só fala por mensagens. Para escalar, o mesmo código roda em dois papéis ligando ou desligando `WORKERS_ENABLED`.
- **Por que hexagonal enxuto:** o caso de uso lê como o enunciado (travar a nota, registrar na inbox, deixar a nota decidir, gravar), com o SQL nos adapters em métodos de nome claro (`insertIfAbsent`, `lockByAccessKey`, `register`). Portas só onde há razão concreta: fila, unidade de trabalho e repositórios. Ficaram de fora CQRS, DDD completo, repositório genérico e microsserviços: seriam superengenharia para dois casos de uso e dois workers.
- **Concessões conscientes:** a camada `application` usa `@nestjs/common` (`@Injectable` e `Logger`); `config/` é transversal; o `/health` fica em `infrastructure` por consultar o banco.

---

## Segurança

A API é a borda do serviço; esta seção diz o que foi tratado, **onde cada item é provado** e o que ficou de fora de propósito.

| Ameaça | Como é tratada | Onde é provado |
|---|---|---|
| **Injeção de SQL** | Todo SQL bruto é parametrizado (*tagged template*; não há SQL concatenado). A chave só chega ao banco depois de validada (44 dígitos ASCII e dígito verificador). | `security.e2e` (8 entradas hostis; as quatro tabelas continuam intactas) |
| **Entrada inválida** | A chave não é "consertada" (espaços sobrando são recusados); `GET` exige UUID; tipos errados (array, objeto estilo NoSQL, `null`, texto solto) e `text/plain` dão `400`. | `security.e2e`, `invoices.e2e`, `access-key.spec` |
| **Atribuição em massa e poluição de protótipo** | O corpo só fornece `accessKey`: `status`, `id`, datas e dados do provedor enviados pelo cliente são ignorados; `__proto__` no JSON não afeta o processo. | `security.e2e` |
| **Consumo de recursos por corpo grande** | Limite explícito de **10 KB** (o payload legítimo tem ~60 bytes); acima disso, `413`. | `security.e2e`, `smoke` |
| **Vazamento de informação em erros** | Contrato único `{ code, message }`. O texto de parsers e do framework **nunca** é repassado, e um erro inesperado (banco, bug) vira `500 internal_error` sem nenhum detalhe; o detalhe e a *stack* vão **só para o log**. | `http-error.filter.spec`, `security.e2e` |
| **Fingerprinting e cache** | `helmet` (sem `X-Powered-By`, `nosniff`, HSTS…) e `Cache-Control: no-store` em toda resposta: os dados da nota são privados. | `security.e2e`, `smoke` |
| **Falha de infraestrutura** | Banco fora: `503` no `/health`, `500` genérico nas demais rotas; ao voltar, a API se recupera sozinha e os workers retomam. Quem trata um erro nunca cria outro: `describeError` não lança com `undefined`, objeto circular ou `BigInt` (um bug real, achado por teste). | `outbox-relay.e2e`, `invoice-atomicity.e2e`, `describe-error.spec`, `periodic-task.spec` |
| **Container** | Usuário não-root; sistema de arquivos **somente leitura** (só `/tmp` é gravável); `cap_drop: ALL`; `no-new-privileges`; reinício automático; banco só em `127.0.0.1`. A imagem é **autocontida**: o motor do Prisma é baixado no *build*, e nada é baixado nem gravado na subida (o container sobe sem internet). | `ci.spec` (guarda o compose e o Dockerfile), `smoke` no CI |
| **Dependências** | `npm audit` documentado: um aviso alto em produção (ReDoS na biblioteca `effect`, só na CLI do Prisma), verificado como inalcançável pelas requisições; ver [O que ficou de fora e por quê](#o-que-ficou-de-fora-e-por-quê). | — |
| **Segredos e CI** | Nenhum segredo no repositório (conteúdo e histórico); credenciais só de desenvolvimento local; o CI tem permissões **só de leitura**. | `ci.spec` |

Dois detalhes de como isso é garantido, porque os dois já falhariam em silêncio: a configuração HTTP (`helmet`, limite, filtro) fica em `src/configure-app.ts`, **usada pelo `main.ts` e pelos testes e2e**, para que o que é testado seja o que sobe; e o teste de fumaça (`npm run smoke`) confere os cabeçalhos e o contrato de erro pelo `main.ts` real, pois um `main.ts` que esquecesse de chamar `configureApp` deixaria os e2e verdes e a aplicação sem proteção.

**O que a API não faz (e por quê)**
- **Autenticação e autorização.** O enunciado não as pede. A consequência precisa ser dita: como a chave de acesso **não é segredo** (vem impressa na nota), hoje qualquer cliente que a conheça pode cadastrá-la e ler o resultado (CNPJ e valor). Em produção, a API ficaria atrás de um gateway com autenticação e escopo por cliente.
- **Limitação de taxa.** A criação é ilimitada, e, sem retenção, as tabelas só crescem. É responsabilidade do gateway, junto com a autenticação.
- **TLS.** A API fala HTTP puro; a terminação TLS é do gateway ou do *ingress*.
- **Confiança na fila.** Quem tem acesso de escrita à tabela forja mensagens do provedor. Num broker real, seriam autenticação do broker, mTLS e assinatura das mensagens.
- **`503` para falha transitória do banco.** Hoje vira `500` genérico; `503` com `Retry-After` seria mais correto.
- **Supply chain do CI.** As *actions* estão fixadas por tag de versão, não pelo SHA do commit.

---

## Observabilidade

O enunciado deixa a ferramenta de observabilidade de fora; esta seção descreve os sinais que o sistema **já emite** e como usá-los para responder "o que aconteceu com esta nota?". São três fontes: os **logs**, o **estado no banco** (que funciona como trilha de auditoria) e o **`/health`**.

**Logs.** Uma linha de JSON por evento, na saída do container (`level`, `timestamp`, `context` e `message`, que traz o campo `event` com um nome estável). `LOG_FORMAT=pretty` dá um formato legível no terminal. O `docker compose` rotaciona os logs (10 MB por arquivo, 3 arquivos por serviço); sem isso o Docker os guardaria sem limite. Os nomes dos eventos vivem num catálogo único no código (`src/application/log-events.ts`), e um teste falha se este quadro divergir dele.

| Evento | Nível | Quando | Campos (além de `event`) |
|---|---|---|---|
| `invoice.created` | log | nota criada | `invoiceId` |
| `invoice.post.idempotent_hit` | log | `POST` repetido com uma chave que já existia | `invoiceId` |
| `invoice.approved` | log | nota aprovada | `invoiceId`, `messageId` |
| `invoice.rejected` | log | nota rejeitada | `invoiceId`, `messageId` |
| `invoice.result.duplicate` | debug | a mesma mensagem de volta, entregue de novo (inbox) | `invoiceId`, `messageId` |
| `invoice.result.already_decided` | warn | mensagem **diferente** para uma nota já decidida (ignorada) | `invoiceId`, `messageId` |
| `invoice.result.unknown_key` | warn | a chave da volta não existe (nada é gravado) | `messageId`, `accessKey` (mascarada) |
| `invoice.result.malformed` | error | envelope inválido (vai para a fila morta) | `reason` |
| `invoice.result.processing_failed` | warn | erro ao aplicar o resultado (será reentregue) | `queueMessageId`, `attempts`, `error` |
| `outbox.publish_failed` | warn | falha ao publicar (nova tentativa agendada) | `messageId`, `attempts`, `retryInMs` |
| `provider.replied` | log | o provedor simulado respondeu | `messageId`, `scenario`, `accessKey` (mascarada) |
| `provider.request.ignored` | log | o provedor simulado não respondeu (cenário silencioso) | `scenario`, `accessKey` (mascarada) |
| `provider.request.malformed` | error | requisição inválida para o provedor (fila morta) | `reason` |
| `provider.request.failed` | warn | erro ao responder (será reentregue) | `queueMessageId`, `error` |
| `http.unhandled_error` | error | erro inesperado numa requisição (o cliente recebe `500` genérico) | `error`, `stack` |
| `health.database_unreachable` | error | o `/health` não alcançou o banco | `error` |
| `outbox-relay.failed`, `result-consumer.failed`, `simulated-provider.failed` | error | uma rodada do worker lançou um erro (o laço continua) | `error` |

**O que NÃO é registrado.** Nem nos logs nem no `last_error` do banco:
- CNPJ, valor, data de emissão, corpo de requisição e respostas do provedor **nunca** são logados.
- A chave de acesso **inteira** nunca é logada. Quando aparece, vem mascarada: `…` mais os 8 últimos dígitos, que **não incluem o CNPJ** (ele está nos dígitos 7 a 20).
- Todo texto de erro passa por `describeError`: chave e CNPJ viram `[chave-omitida]` e `[cnpj-omitido]`; a linha de tabela que o PostgreSQL pode anexar a uma violação de restrição é ocultada; caminhos de arquivo e trechos de código dos erros do Prisma são removidos (esse texto também é gravado no banco, em `last_error`).
- Motivos de mensagens malformadas, que vêm de fora, são cortados em 60 caracteres e sem dados.
- A *stack* de um erro `500` vai **só para o log**, nunca para o cliente; ela mantém caminhos de arquivo (servem ao diagnóstico), mas também sai sem chave e sem CNPJ.
- Prova: `test/log-privacy.e2e-spec.ts` exercita **todos** os eventos, mais uma violação real de restrição do banco, e falha se qualquer dado sensível aparecer no log ou no `last_error`; as proteções foram removidas de propósito, uma a uma, para provar que o teste as pega.
- **Limite conhecido:** um valor monetário solto num texto de erro livre não tem um padrão detectável, e por isso não é redigido; a garantia é que o código nunca o interpola numa mensagem.

**O banco como trilha de auditoria.** Cada tabela guarda o rastro do que aconteceu:

| Tabela | O que registra |
|---|---|
| `invoices` | estado atual, `created_at`, `approved_at` ou `rejected_at`, motivo da rejeição |
| `outbox` | a mensagem de ida: `status`, `attempts`, `last_error`, `next_attempt_at`, `published_at` |
| `queue_messages` | cada mensagem da fila: `status` (inclusive `DEAD`), `attempts`, `last_error`, `locked_until` |
| `processed_messages` | a inbox: qual mensagem foi aplicada a qual nota e quando |

**Roteiro operacional.** Consultas prontas (nenhuma seleciona CNPJ, valor nem chave). Rode com `docker compose exec db psql -U nota -d nota_fiscal -c "<consulta>"`. Elas são executadas por um teste (`test/runbook.e2e-spec.ts`) contra o esquema real, então não ficam desatualizadas.

Quantas notas há em cada estado:

```sql
SELECT status, count(*) FROM invoices GROUP BY status ORDER BY status;
```

Notas paradas em análise há mais de 5 minutos, com o que aconteceu com a mensagem de ida:

```sql
SELECT i.id, i.created_at, o.status AS outbox, o.attempts, o.last_error
FROM invoices i
LEFT JOIN outbox o ON o.invoice_id = i.id
WHERE i.status = 'ANALISE' AND i.created_at < now() - interval '5 minutes'
ORDER BY i.created_at
LIMIT 50;
```

Mensagens na fila morta, com o motivo (o que nunca poderá ser processado):

```sql
SELECT id, topic, attempts, last_error, created_at
FROM queue_messages
WHERE status = 'DEAD'
ORDER BY created_at DESC
LIMIT 50;
```

Situação do outbox (acúmulo de mensagens a publicar):

```sql
SELECT status, count(*) AS total, max(attempts) AS max_attempts, min(next_attempt_at) AS next_attempt
FROM outbox
GROUP BY status;
```

Mensagens do outbox que falharam ao publicar e aguardam nova tentativa:

```sql
SELECT id, attempts, last_error, next_attempt_at
FROM outbox
WHERE status = 'PENDING' AND attempts > 0
ORDER BY next_attempt_at
LIMIT 50;
```

Mensagens da fila com a trava vencida (um consumidor que pode ter morrido; elas serão reentregues):

```sql
SELECT id, topic, attempts, locked_until
FROM queue_messages
WHERE status = 'PROCESSING' AND locked_until < now()
ORDER BY locked_until
LIMIT 50;
```

Por que as notas foram rejeitadas:

```sql
SELECT rejection_reason, count(*)
FROM invoices
WHERE status = 'REJEITADA'
GROUP BY rejection_reason
ORDER BY count(*) DESC;
```

Linha do tempo de uma nota (troque o UUID pelo `id` da nota):

```sql
SELECT 'criada' AS evento, i.created_at AS quando, 'ANALISE' AS detalhe
FROM invoices i WHERE i.id = '00000000-0000-4000-8000-000000000000'
UNION ALL
SELECT 'mensagem de ida ' || o.status::text, coalesce(o.published_at, o.created_at), 'tentativas=' || o.attempts
FROM outbox o WHERE o.invoice_id = '00000000-0000-4000-8000-000000000000'
UNION ALL
SELECT 'resultado aplicado', p.processed_at, 'messageId=' || p.message_id
FROM processed_messages p WHERE p.invoice_id = '00000000-0000-4000-8000-000000000000'
UNION ALL
SELECT 'decidida ' || i.status::text, coalesce(i.approved_at, i.rejected_at), coalesce(i.rejection_reason, '')
FROM invoices i WHERE i.id = '00000000-0000-4000-8000-000000000000' AND i.status <> 'ANALISE'
ORDER BY quando;
```

**Saúde.** `GET /health` responde `200` com o banco ativo e `503` (`database_unavailable`) sem ele; o `healthcheck` do Docker o usa e o `restart` reinicia o container se o processo cair.

**O que não há (e por quê).**
- Métricas, *tracing* e painéis: fora do escopo do enunciado. Os nomes de evento acima já são contadores em potencial.
- *Access log* (uma linha por requisição) e `request-id`: a correlação entre o HTTP e o processamento assíncrono é por `invoiceId` e `messageId`.
- Uma **trilha de eventos por nota** (uma tabela `invoice_events`, só de inserção, gravada na mesma transação): hoje há o estado atual e os carimbos de data, e a última consulta acima reconstrói o essencial. A tabela daria o histórico completo (inclusive resultados duplicados e ignorados, que hoje só existem no log), ao custo de uma escrita extra por nota e de uma política de retenção; ficou como próximo passo.
- Logs numa **tabela do banco**: descartado de propósito. Eles se perderiam justamente quando o banco cai, que é quando mais fazem falta.

---

## Decisões e trade-offs

| Decisão | Por quê | Alternativa descartada |
|---|---|---|
| **Prisma**, com SQL explícito (`$queryRaw`) para `ON CONFLICT` e `FOR UPDATE SKIP LOCKED` | Tipos e migrations no caminho comum; onde a semântica do banco **é** o produto, SQL direto (um `SELECT` + `INSERT` teria condição de corrida). | TypeORM |
| **`POST` idempotente:** `201` na criação, `200` com a nota existente no retry | A chave é um identificador natural; retry por timeout é o caso esperado e não deve ser erro. Simétrico à idempotência do consumidor. A garantia vem do banco, não do código HTTP. | `409 Conflict` |
| **Estados finais imutáveis** (um resultado posterior é ignorado, com `WARN`) | O enunciado só descreve transições a partir de `ANALISE`; reverter em silêncio decisões já comunicadas é fonte de incidente; cancelamento tardio de NF-e é um evento próprio, não um resultado de consulta. | Permitir `REJEITADA → APROVADA` |
| **DV módulo 11 na entrada** e **`cancelled` ausente rejeita** | Simetria de rigor nas duas bordas; o DV é formato, não regra de negócio; presumir "não cancelada" seria aprovar uma nota de situação desconhecida, o pior erro do domínio. | Só 44 dígitos; `cancelled = false` por padrão |
| **Transactional outbox + relay** | Resolve o *dual-write* (gravar no banco e publicar são dois sistemas): a mensagem nunca se perde nem fica órfã. | Publicar no request |
| **Fila em tabela atrás de uma porta** | Permitido pelo enunciado; sobrevive a restart; torna a reentrega real e testável (visibility timeout, `nack`, fila morta). | Fila em memória (perde mensagens) |
| **Inbox + `FOR UPDATE` + guarda de estado**, numa transação | A inbox cobre a reentrega da mesma mensagem; a guarda cobre mensagens *diferentes* para a mesma nota; o lock serializa as concorrentes. `ack` só depois do commit. | Só a guarda de estado |
| **`amount` como texto decimal**, datas ISO-8601 com fuso | `number` em JSON é ponto flutuante; sem fuso a data é ambígua. | `number` |
| **Banco como última linha de defesa:** `CHECK`s de formato e de coerência entre estado e campos | Se o código errar, dado incoerente não entra. Automatizado em testes. | Só validação em código |
| **Testes com PostgreSQL real** (Testcontainers) | R5, R6 e R7 dependem de restrição, transação e lock reais; mock de banco não prova nada disso. | Banco em memória / mocks |
| **Provedor simulado ligado no compose** | Quem avalia vê o fluxo completo só com `curl`, sem ler os testes. Desligado por padrão: nada de simulação em produção por esquecimento. | Simular só nos testes |
| **Logs estruturados em JSON (uma linha por evento), com eventos nomeados**, no lugar de métricas | Observabilidade real está fora de escopo; os nomes (`invoice.approved`, `invoice.result.duplicate`…) já viram contadores sem tocar no domínio. `LOG_FORMAT=pretty` dá um formato legível para desenvolvimento. | Prometheus/OTel |
| **Idioma:** identificadores, banco, API e commits em inglês; só `ANALISE`/`APROVADA`/`REJEITADA` em português; textos para humanos e docs em português | O enunciado define os três status; o resto segue o padrão de código. | Tudo em português ou tudo em inglês |

Glossário enunciado → código: nota = `Invoice`/`invoices`, chave de acesso = `accessKey`/`access_key`, valor = `amount`, data de emissão = `issueDate`, cancelada = `cancelled`, motivo = `rejectionReason`, data de aprovação = `approvedAt`.

---

## Testes

Cobrem cada regra e cada teste exigido, sempre contra PostgreSQL real nos e2e. Os e2e ficam em `test/*.e2e-spec.ts` (os nomes abaixo omitem o sufixo `-spec.ts`) e os unitários ao lado do código, em `src/**/*.spec.ts`.

| Exigido pelo enunciado | Onde está provado |
|---|---|
| A criação em `ANALISE` e a mensagem de ida | `invoices.e2e`, `outbox-relay.e2e` (a mensagem chega à fila) |
| A aprovação só depois de um resultado completo | `result-consumer.e2e`, `simulated-provider.e2e`, `scheduled-pipeline.e2e` |
| A rejeição por cancelada ou incompleta | `result-consumer.e2e` (cancelada, cada campo ausente, nulo, inválido), `simulated-provider.e2e` |
| Duas requisições com a mesma chave | `invoices.e2e`: em sequência e **10 simultâneas** (1 cria, 9 recebem a mesma nota; 1 nota, 1 mensagem) |
| A mesma mensagem de volta entregue duas vezes | `result-consumer.e2e`: duas cópias; **reentrega real** (processou, o `ack` se perdeu, a fila entrega de novo); três entregas simultâneas |
| **Reentrega** (exigida) | `message-queue.e2e`: visibility timeout, `nack` com espera, limite de entregas e fila morta |
| Falha ao publicar (R7) | `outbox-relay.e2e` (broker fora, backoff, lote parcial), `invoice-atomicity.e2e` (falha ao gravar o outbox desfaz a nota) |
| Restrições do banco | `database-constraints.e2e` (UNIQUE, CHECKs, chaves estrangeiras, PK da inbox) |
| O pipeline rodando sozinho | `scheduled-pipeline.e2e`: workers ligados; o cliente só faz o `POST` |

- **O provedor, nos testes, é simulado publicando a mensagem de volta** na fila: os testes de consumo a publicam diretamente, e os de pipeline usam o `SimulatedProvider`. Nenhum fornecedor real é integrado.
- **Testes de mutação (manuais).** Para cada proteção importante (o `ON CONFLICT`, o `FOR UPDATE`, o `SKIP LOCKED`, a inbox, a guarda de estado, a transação única, os `CHECK`s, o agendador), a proteção foi **removida de propósito** e o teste precisava falhar. Quando algum não falhava, o teste foi reescrito até falhar. É assim que se sabe que os testes protegem algo, e não só passam.
- **O tempo é simulado, sem `sleep`:** os testes movem `locked_until` e `available_at` no banco (consumidor que "morre", espera que passa) e chamam `processBatch()` dos workers.
- **Isolamento:** cada arquivo e2e roda num banco próprio clonado de um modelo já migrado.
- **CI (GitHub Actions):** `.github/workflows/ci.yml` roda, a cada push na `main` e em cada pull request, três jobs em paralelo: tipos, lint, build e unitários; os e2e (PostgreSQL real via Testcontainers); e o `docker compose up` seguido do `npm run smoke`. As permissões do workflow são só de leitura.
- **Teste de arquitetura:** `src/architecture.spec.ts` (regra de dependência) e `src/readme.spec.ts` (os dois READMEs têm a mesma estrutura e as chaves de exemplo são válidas e cobrem os cinco cenários).

---

## O que ficou de fora e por quê

**Por escopo do enunciado:** broker real (RabbitMQ, SQS, Kafka), provedor real, observabilidade real (métricas, tracing) e nuvem. A fila é uma tabela atrás da porta `MessageQueue`; trocá-la é escrever outro adapter.

**Escolhas conscientes:**
- **Autenticação, autorização, *rate limiting* e multi-tenant:** o enunciado não pede e nada disso muda o pipeline; em produção ficariam na borda (gateway ou *guard*).
- **Listagem, paginação, OpenAPI/Swagger e versionamento:** o exercício é o pipeline de entrada, não a superfície da API. Dois endpoints (`POST /invoices` e `GET /invoices/:id`, mais `GET /health`) bastam para criar uma nota e acompanhar o fluxo.
- **Reprocessar a fila morta:** exige uma ferramenta operacional e uma decisão de produto (quem autoriza reenfileirar?). O estado `DEAD` e o motivo já ficam guardados.
- **Retenção e limpeza de `outbox`, `queue_messages` e `processed_messages`:** dependem de uma política de dados (por quanto tempo guardar), que o enunciado não define. Sem limpeza, as tabelas só crescem.
- **Validar o DV do CNPJ e conferir o CNPJ devolvido com o embutido na chave:** não é pedido e criaria uma regra de negócio inventada. Hoje só se confere que são 14 dígitos; seria uma melhoria natural.
- **Reabrir uma nota rejeitada por dado incompleto:** o enunciado só descreve transições a partir de `ANALISE`. Reabrir exigiria regras novas (ordem de chegada, reversão de decisão já comunicada); um endpoint explícito e auditado seria o caminho.
- **Frontend:** o exercício pede só o serviço.

**Limitações conhecidas:**
- As migrations são aplicadas na subida do container da API (`prisma migrate deploy`): simples para o `docker compose`. Em produção seria um passo separado (um *job* de migração), e a CLI do Prisma não precisaria ir na imagem final.
- **`npm audit`:** reporta um aviso de severidade alta em dependência de **produção** (ReDoS na biblioteca `effect`, usada só pela CLI do Prisma: `prisma` → `@prisma/config` → `effect`). Verificado: nem o código da aplicação nem o cliente gerado a importam, então não está no caminho de nenhuma requisição; a correção que o npm sugere (rebaixar para o Prisma 6) seria uma regressão. Fica como ponto a revisar na próxima versão do Prisma. As demais vulnerabilidades listadas vêm de ferramentas de desenvolvimento.
- O relay mantém uma transação aberta enquanto publica; com um broker externo lento, o certo seria travar linha a linha. Para uma fila no mesmo banco não pesa.
- O outbox tenta para sempre (espera de até 60 s): perder a mensagem de uma nota seria pior. Em produção, alertar por `attempts` alto.
- A concorrência (`SKIP LOCKED`, locks) está provada com conexões concorrentes e testes determinísticos de lock, **não** com várias réplicas reais da aplicação.
- A suíte e2e exige Docker. O `docker compose up` é coberto por um teste de fumaça (`npm run smoke`, também executado no CI), que confere os cinco cenários, mas não substitui testes de carga nem de falha de infraestrutura.

---

## Configuração

Variáveis de ambiente da aplicação (todas opcionais; veja `.env.example`):

| Variável | Padrão | Efeito |
|---|---|---|
| `DATABASE_URL` | definida no compose | conexão com o PostgreSQL |
| `PORT` | `3000` | porta da API dentro do container |
| `WORKERS_ENABLED` | `true` | liga o relay e o consumidor (só `false` desliga) |
| `SIMULATED_PROVIDER` | `false` (`true` no compose) | liga o provedor simulado (só `true` liga) |
| `WORKER_INTERVAL_MS` | `1000` | intervalo dos workers |
| `QUEUE_VISIBILITY_TIMEOUT_MS` | `30000` | prazo antes de uma mensagem não confirmada ser reentregue |
| `QUEUE_MAX_ATTEMPTS` | `5` | entregas antes de ir para a fila morta |
| `BACKOFF_BASE_MS` / `BACKOFF_MAX_MS` | `1000` / `60000` | espera exponencial entre tentativas |
| `LOG_FORMAT` | `json` | `json` = uma linha de JSON por evento; `pretty` = texto legível para desenvolvimento |

No `docker compose`: `API_HOST_PORT` (`3000`), `DB_HOST_PORT` (`5433`) e `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` (`nota` / `nota` / `nota_fiscal`). **Essas credenciais são apenas de desenvolvimento local**; o banco só escuta em `127.0.0.1`. Nenhum segredo está no repositório.

---

## Uso de IA

Este projeto foi feito com **Claude Code** (modelos Claude Opus 5.5 e Sonnet 5.5). Onde o trailer `Co-Authored-By` aparece no histórico, ele indica a coautoria da ferramenta.

**Como foi usada.** Primeiro, uma análise e um plano **por escrito** (num documento fora do repositório), com as dúvidas respondidas antes de qualquer código. Depois, fases pequenas (infraestrutura, domínio, persistência, API, fila, consumidor, provedor simulado, revisão da suíte). O autor revisou e aprovou cada fase antes do commit. As regras de trabalho para agentes de IA neste repositório (arquitetura, invariantes, convenções e regras de teste) estão em [`AGENTS.md`](AGENTS.md); o `CLAUDE.md` apenas o importa.

**O que a ferramenta gerou:** a maior parte do código e dos testes, os arquivos Docker, o desenho das tabelas, a primeira versão da documentação e deste README.

**O que o autor decidiu:**
- Prisma com SQL explícito; `POST` idempotente com `200`; estados finais imutáveis; DV módulo 11 na entrada e `cancelled` ausente rejeitando. As justificativas destas quatro decisões foram elaboradas pelo autor com apoio de IA.
- O provedor simulado no `docker compose`.
- O idioma (identificadores em inglês, só os três status em português) e commits em inglês.
- Revisar a exposição de dados sensíveis, o que levou à varredura do repositório e a restringir a porta do banco a `127.0.0.1`.

**Como o resultado foi verificado, e o que a verificação encontrou.** A verificação não se apoiou em inspeção do código. Cada fase foi revisada e aprovada pelo autor antes do commit, e o resultado foi conferido com testes contra PostgreSQL real, **testes de mutação** (remover uma proteção de propósito e exigir que um teste falhe), uma simulação de **clone limpo** (instalar, testar e subir como um avaliador faria) e revisões específicas pedidas pelo autor: exposição de dados sensíveis, aderência do README ao enunciado e sinais de maturidade do repositório. Isso encontrou defeitos reais, introduzidos pela geração e todos corrigidos:
- A justificativa de `POST` idempotente descrevia um *rollback* que não ocorre com `ON CONFLICT DO NOTHING` (o `INSERT` devolve zero linhas).
- O `UPDATE … RETURNING` do PostgreSQL **não garante ordem**; um teste de ordem falhou e a consulta passou a reordenar o resultado.
- Os testes e2e **rodavam arquivos em paralelo** apesar da configuração, e um apagava os dados do outro. Corrigido com um banco por arquivo.
- Testes que **não detectavam** a remoção de proteções (`FOR UPDATE`, `SKIP LOCKED`) só foram descobertos quebrando a proteção de propósito; foram reescritos.
- O agendador dos workers derrubaria o processo com uma exceção síncrona, e a **primeira correção estava errada** (deixaria todas as rodadas seguintes puladas para sempre); o teste continuou falhando e mostrou o erro.
- Falhas intermitentes tiveram uma causa **ambiental** confirmada com medição: o relógio da VM saltando para trás (ver *Solução de problemas*).
- Num clone limpo, `npm test` **falhava**: o cliente do Prisma é gerado e não vai no git. Passou a ser gerado no `postinstall`.
- O README afirmava "logs estruturados", mas os logs eram texto em várias linhas. Passaram a ser JSON, uma linha por evento.
- O README foi ajustado para refletir o enunciado: a publicação é feita pelo relay (o request só registra a mensagem), o simulador roda no mesmo container, o `messageId` é uma adição justificada e cada item fora de escopo ganhou o motivo.

---

## Solução de problemas

- **Porta ocupada:** `API_HOST_PORT=3001 DB_HOST_PORT=5434 docker compose up --build`.
- **Os testes e2e falham logo na subida:** confira se o Docker está rodando (`docker ps`).
- **Falha intermitente nos e2e em WSL2 ou em máquina virtual:** o relógio dessas máquinas pode **saltar para trás**; medido aqui, ~1,9 s a cada ~30 s. Se o salto cai entre gravar uma mensagem (que carimba `available_at = now()`) e pegá-la, a mensagem parece estar "no futuro" por ~2 s. Em produção isso seria só um atraso, sem perda nem duplicidade; nos testes é uma chance pequena de falha (estimada em 2 a 3% por rodada). Não foi escondida com *retry*. Rodar de novo costuma resolver; sincronizar o relógio da máquina pode ajudar (não foi verificado qual ajuste resolve no seu ambiente).
- **Avisos `EBADENGINE` no `npm ci`:** em versões do Node 22 anteriores à 22.22, o npm avisa que algumas ferramentas **de desenvolvimento** declaram um Node mais novo: `@angular-devkit/*` e `@nestjs/schematics` (do Nest CLI), `testcontainers` (dos testes e2e) e `undici` (usado pelo `testcontainers`). São **avisos**, não erros, e nenhuma é dependência de produção: o projeto foi verificado no Node 22.16 (typecheck, lint, build e todos os testes). Usar o Node 22 mais recente elimina os avisos.
- **Gerar um lockfile novo:** use o npm 11 (`npx npm@11 install`); o npm 10 que acompanha o Node 22 falha ao resolver a árvore (`Cannot read properties of null (reading 'edgesOut')`). Para instalar a partir do lockfile existente, o `npm ci` basta.
